// The private offline snapshot: the last successful sync of animals, pens and bases, kept encrypted on the device.
// Pure core: the disk, the key store, the crypto and the clock are PORTS (offline.ts wires AsyncStorage, SecureStore and
// expo-crypto AES-GCM; node tests pass fakes). No React, no Expo.
//
// Rules this file enforces (each has a test):
//  - a record belongs to ONE (userId, farmId, dataMode, schema version, kind); the storage key says so, the encrypted envelope
//    repeats it, and the storage key is the AES-GCM additional data, so a record copied under another key does not decrypt;
//  - every record has its own fresh nonce (the crypto port makes one per call); the key lives only in the key store;
//  - anything damaged, truncated, of another version, key or scope is "no snapshot" (and is removed): it never throws;
//  - a write reports 'failed' when the disk or the crypto failed, verified by reading it back; it never reports success it did not do;
//  - clearAll() (logout, revoked access) makes pending/in-flight writes drop their record, deletes the key first (so what remains
//    on disk cannot be read any more) and then the records; it reports whether that is durable;
//  - operations run one after another, so a clear that follows a write always wins.
import type { DataMode } from '../types';
import { restoreKind, type SnapshotKind } from './offlineSnapshot.ts';

export const SNAPSHOT_SCHEMA = 1;
export const SNAP_PREFIX = 'qamqor.snap.';
export const SNAP_KEY_NAME = 'qamqor.snap.key.v1';

export interface Kv {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}
export interface SnapDisk extends Kv {
  /** every key on the disk (the store only looks at its own prefix) */
  keys(): Promise<string[]>;
}
export interface CryptoPort {
  /** a new random 256-bit key, encoded as a string the key store can hold */
  newKey(): Promise<string>;
  /** authenticated encryption with a fresh random nonce; `aad` is authenticated, not secret. Returns one opaque string. */
  encrypt(key: string, plaintext: string, aad: string): Promise<string>;
  /** throws when the key, the aad or any byte of `sealed` is not the original */
  decrypt(key: string, sealed: string, aad: string): Promise<string>;
}

export interface SnapScope {
  userId: string;
  farmId: string;
}
export interface SnapshotValue<T = unknown> {
  data: T;
  /** when the data was synced (the device clock at the time of the successful response) */
  syncedAt: number;
  mode: DataMode;
}
export type WriteResult = 'written' | 'failed' | 'skipped';

interface Envelope {
  v: number;
  kind: string;
  u: string;
  f: string;
  m: string;
  at: number;
  data: unknown;
}

const MODES: readonly string[] = ['REAL', 'MANUAL', 'AUTO'];
const isMode = (v: unknown): v is DataMode => typeof v === 'string' && MODES.includes(v);
const RETRIES = 3;

export interface OfflineStore {
  /** Encrypt and keep `data` as the last successful sync. 'skipped' = nothing to key it by, or a wipe happened meanwhile. */
  write(scope: SnapScope, mode: DataMode, kind: SnapshotKind, data: unknown): Promise<WriteResult>;
  /** The snapshot, or null. `mode` null = the farm's mode is not confirmed (offline start): the LAST CONFIRMED mode is used. */
  read(scope: SnapScope, mode: DataMode | null, kind: SnapshotKind): Promise<SnapshotValue | null>;
  /** remember the mode the server last confirmed for this user + farm (so an offline start knows which snapshot to open) */
  writeMode(scope: SnapScope, mode: DataMode): Promise<WriteResult>;
  /** logout / revoked access: delete the key and every record. Never throws. */
  clearAll(): Promise<{ durable: boolean }>;
}

/**
 * Is this error of the key store a definite "the key is gone / cannot be decrypted / is invalid"? The words are those of expo-secure-store and the
 * Android Keystore; they are NOT verified on a real restored phone. A transient word (locked, busy, timeout) wins; an unknown error counts as transient.
 */
export function keyIsLost(e: unknown): boolean {
  const text = `${(e as { code?: unknown })?.code ?? ''} ${(e as { message?: unknown })?.message ?? e}`;
  if (/lock|unavailable|busy|timeout|timed out|interrupt|not authenticated|network|io ?error/i.test(text)) return false;
  return /decrypt|invalid.?key|key.{0,20}(missing|not found|invalidated|permanently)|(missing|not found).{0,20}key|bad.?padding|aead/i.test(text);
}

export function createOfflineStore(ports: { disk: SnapDisk; keys: Kv; crypto: CryptoPort; clock: () => number }): OfflineStore {
  const { disk, keys, crypto, clock } = ports;
  let chain: Promise<unknown> = Promise.resolve();
  /** moves on every clearAll: work requested before it is dropped */
  let generation = 0;

  function run<T>(fn: () => Promise<T>): Promise<T> {
    const p = chain.then(fn);
    chain = p.catch(() => {});
    return p;
  }

  const enc = (s: string) => encodeURIComponent(s);
  const recordKey = (scope: SnapScope, mode: DataMode, kind: SnapshotKind) =>
    `${SNAP_PREFIX}${kind}.s${SNAPSHOT_SCHEMA}.${enc(scope.userId)}.${enc(scope.farmId)}.${mode}`;
  const modeKey = (scope: SnapScope) => `${SNAP_PREFIX}mode.s${SNAPSHOT_SCHEMA}.${enc(scope.userId)}.${enc(scope.farmId)}`;
  const valid = (scope: SnapScope) => typeof scope?.userId === 'string' && !!scope.userId && typeof scope.farmId === 'string' && !!scope.farmId;

  async function getKey(create: boolean): Promise<string | null> {
    let have: string | null;
    try {
      have = await keys.get(SNAP_KEY_NAME);
    } catch (e) {
      // Only a DEFINITE loss of the key (restore from a backup to another phone: the Keystore key is not there, the stored value cannot be
      // decrypted) drops the dead entry and makes a new key on a write; the old records are removed as damaged when read. Any other error
      // (device locked at boot, store busy, unknown) is rethrown and deletes nothing: the cache stays and the next try may work.
      if (!create || !keyIsLost(e)) throw e;
      await keys.remove(SNAP_KEY_NAME);
      have = null;
    }
    if (have) return have;
    if (!create) return null;
    const fresh = await crypto.newKey();
    await keys.set(SNAP_KEY_NAME, fresh);
    if ((await keys.get(SNAP_KEY_NAME)) !== fresh) throw new Error('key read-back mismatch');
    return fresh;
  }

  async function putRecord(storageKey: string, env: Envelope, gen: number): Promise<WriteResult> {
    if (gen !== generation) return 'skipped';
    try {
      const key = await getKey(true);
      if (!key) return 'failed';
      const sealed = await crypto.encrypt(key, JSON.stringify(env), storageKey);
      const value = `${SNAPSHOT_SCHEMA}:${sealed}`;
      await disk.set(storageKey, value);
      if ((await disk.get(storageKey)) !== value) throw new Error('read-back mismatch');
      if (gen !== generation) {
        // a wipe began while this write was running: its record must not outlive it (the wipe itself runs right after us)
        await disk.remove(storageKey).catch(() => {});
        return 'skipped';
      }
      return 'written';
    } catch {
      return 'failed';
    }
  }

  async function getRecord(storageKey: string, expect: { kind: string; u: string; f: string; m: string | null }): Promise<Envelope | null> {
    let raw: string | null;
    try {
      raw = await disk.get(storageKey);
    } catch {
      return null;
    }
    if (raw === null) return null;
    const bad = async () => {
      await disk.remove(storageKey).catch(() => {}); // damaged: no snapshot, and not kept
      return null;
    };
    const cut = raw.indexOf(':');
    if (cut < 1 || raw.slice(0, cut) !== String(SNAPSHOT_SCHEMA)) return bad();
    let key: string | null;
    try {
      key = await getKey(false);
    } catch {
      return null;
    }
    if (!key) return bad(); // no key: nothing here can ever be read
    try {
      const plain = await crypto.decrypt(key, raw.slice(cut + 1), storageKey);
      const env = JSON.parse(plain) as Partial<Envelope> | null;
      if (
        !env || typeof env !== 'object' || env.v !== SNAPSHOT_SCHEMA || env.kind !== expect.kind || env.u !== expect.u || env.f !== expect.f ||
        (expect.m !== null && env.m !== expect.m) || typeof env.at !== 'number' || !Number.isFinite(env.at)
      ) return bad();
      return env as Envelope;
    } catch {
      return bad();
    }
  }

  async function lastMode(scope: SnapScope): Promise<DataMode | null> {
    const env = await getRecord(modeKey(scope), { kind: 'mode', u: scope.userId, f: scope.farmId, m: null });
    const m = (env?.data as { mode?: unknown } | undefined)?.mode;
    return env && isMode(m) ? m : null;
  }

  return {
    write(scope, mode, kind, data) {
      if (!valid(scope) || !isMode(mode)) return Promise.resolve('skipped');
      const gen = generation;
      return run(() => putRecord(recordKey(scope, mode, kind), { v: SNAPSHOT_SCHEMA, kind, u: scope.userId, f: scope.farmId, m: mode, at: clock(), data }, gen));
    },

    writeMode(scope, mode) {
      if (!valid(scope) || !isMode(mode)) return Promise.resolve('skipped');
      const gen = generation;
      return run(() => putRecord(modeKey(scope), { v: SNAPSHOT_SCHEMA, kind: 'mode', u: scope.userId, f: scope.farmId, m: '-', at: clock(), data: { mode } }, gen));
    },

    read(scope, mode, kind) {
      if (!valid(scope)) return Promise.resolve(null);
      const gen = generation;
      return run(async () => {
        try {
          if (gen !== generation) return null;
          const m = mode ?? (await lastMode(scope));
          if (!m || !isMode(m)) return null;
          const env = await getRecord(recordKey(scope, m, kind), { kind, u: scope.userId, f: scope.farmId, m });
          if (!env || gen !== generation) return null;
          const data = restoreKind(kind, env.data);
          if (data === null) {
            await disk.remove(recordKey(scope, m, kind)).catch(() => {});
            return null;
          }
          return { data, syncedAt: env.at, mode: m };
        } catch {
          return null;
        }
      });
    },

    clearAll() {
      generation++; // before queueing: everything asked earlier and not yet done is dropped
      return run(async () => {
        try {
          let keyGone = false;
          for (let i = 0; i < RETRIES && !keyGone; i++) {
            try {
              await keys.remove(SNAP_KEY_NAME);
              keyGone = true;
            } catch {
              /* retry */
            }
          }
          let recordsGone = false;
          try {
            const all = (await disk.keys()).filter((k) => k.startsWith(SNAP_PREFIX));
            let left = 0;
            for (const k of all) {
              let ok = false;
              for (let i = 0; i < RETRIES && !ok; i++) {
                try {
                  await disk.remove(k);
                  ok = true;
                } catch {
                  /* retry */
                }
              }
              if (!ok) left++;
            }
            recordsGone = left === 0;
          } catch {
            recordsGone = false;
          }
          // without the key what remains cannot be read; without the records nothing remains: either is durable
          return { durable: keyGone || recordsGone };
        } catch {
          return { durable: false };
        }
      });
    },
  };
}
