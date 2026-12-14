// Test helpers for the session: in-memory stores that can fail on demand. Not shipped (only the tests import it).
import type { AuthResponse, MembershipDto, UserDto } from '../types';
import type { CoreApi } from './sessionCore.ts';
import type { KV } from './sessionStore.ts';

export type Op = 'get' | 'set' | 'remove';
/** fail calls number `from` .. `from + count - 1` of the operation; `after` = the write happens and then it throws */
export interface Fault {
  op: Op;
  from: number;
  count: number;
  after?: boolean;
}

export interface Mem extends KV {
  data: Map<string, string>;
  calls: Record<Op, number>;
  faults: Fault[];
}

export function mem(faults: Fault[] = []): Mem {
  const data = new Map<string, string>();
  const calls: Record<Op, number> = { get: 0, set: 0, remove: 0 };
  const m: Mem = {
    data,
    calls,
    faults,
    async get(k) {
      const n = calls.get++;
      if (m.faults.some((f) => f.op === 'get' && n >= f.from && n < f.from + f.count)) throw new Error('get failed');
      return data.get(k) ?? null;
    },
    async set(k, v) {
      const n = calls.set++;
      const f = m.faults.find((x) => x.op === 'set' && n >= x.from && n < x.from + x.count);
      if (f) {
        if (f.after) data.set(k, v);
        throw new Error('set failed');
      }
      data.set(k, v);
    },
    async remove(k) {
      const n = calls.remove++;
      const f = m.faults.find((x) => x.op === 'remove' && n >= x.from && n < x.from + x.count);
      if (f) {
        if (f.after) data.delete(k);
        throw new Error('remove failed');
      }
      data.delete(k);
    },
  };
  return m;
}

export const user = (id: string): UserDto => ({ id, email: `${id}@x.kz`, fullName: `User ${id}`, phone: null });
export const membership = (farmId: string): MembershipDto => ({ farmId, farmName: `Farm ${farmId}`, role: 'OWNER' }) as unknown as MembershipDto;
export const auth = (id: string, farms = ['f1']): AuthResponse => ({ token: `t-${id}`, user: user(id), memberships: farms.map(membership) }) as unknown as AuthResponse;

/** an API whose /auth/me answers for whoever the current token belongs to */
export function fakeApi(opts: { meFails?: boolean; farms?: string[] } = {}): CoreApi & { token: string | null; farm: string | null } {
  const a = {
    token: null as string | null,
    farm: null as string | null,
    gen: 0,
    setAuthToken(t: string | null) {
      a.token = t;
      a.gen++;
    },
    setFarmId(id: string | null) {
      a.farm = id;
    },
    authGeneration: () => a.gen,
    async me() {
      if (opts.meFails || !a.token) throw new Error('offline');
      const id = a.token.replace(/^t-/, '');
      return { user: user(id), memberships: (opts.farms ?? ['f1', 'f2']).map(membership) };
    },
  };
  return a;
}

export const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};
