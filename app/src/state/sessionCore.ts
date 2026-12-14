// The signed-in session: who is signed in, which farm, how it is stored. No React, no Expo: session.tsx renders this state
// and node --test runs the very same code with in-memory stores.
//
// Rules:
//  - a sign-in builds one coherent session and persists it once (one record, see sessionStore);
//  - sign-out is durable (overwrite, then delete) and, when it is not, the user is told and may retry;
//  - a stored session that could not be READ is never deleted; the user may retry or sign in;
//  - a sign-in whose record could not be saved works in memory and says so; an older record that may remain is wiped
//    so that a restart cannot bring another account back silently (and if even that fails, the user is told).
import type { AuthResponse, MembershipDto, UserDto } from '../types';
import type { SessionStore } from './sessionStore';

/** why the stored session may not match what the user sees after a restart */
export type SaveIssue = null | 'restartLogin' | 'oldMayReturn';

export interface SessionView {
  user: UserDto | null;
  memberships: MembershipDto[];
  farmId: string | null;
  /** the stored session is still being restored */
  restoring: boolean;
  /** the last sign-out may not survive a restart */
  signOutIssue: boolean;
  /** the stored session could not be read (storage error); it was not touched */
  restoreIssue: boolean;
  /** the last sign-in could not be stored: restartLogin = sign in again after a restart; oldMayReturn = a previous account may reappear */
  saveIssue: SaveIssue;
}

export interface CoreApi {
  setAuthToken(token: string | null): void;
  setFarmId(id: string | null): void;
  me(): Promise<{ user: UserDto; memberships: MembershipDto[] }>;
  authGeneration(): number;
}

export interface SessionCore {
  view(): SessionView;
  restore(): Promise<void>;
  signIn(r: AuthResponse): Promise<void>;
  signOut(): Promise<void>;
  selectFarm(id: string): void;
  changeFarm(): void;
  /** asks the server for the current user and memberships (the record already names the user; this refreshes the rest) */
  refresh(): Promise<void>;
  /** repeat the clean-up of the last sign-out */
  retrySignOut(): Promise<void>;
}

const EMPTY: SessionView = { user: null, memberships: [], farmId: null, restoring: true, signOutIssue: false, restoreIssue: false, saveIssue: null };

export function createSessionCore(deps: { store: SessionStore; api: CoreApi; onReset: () => void; onView: (v: SessionView) => void }): SessionCore {
  const { store, api, onReset } = deps;
  let v: SessionView = { ...EMPTY };
  let token: string | null = null;
  let wantedFarm: string | null = null; // the farm of the stored record while the memberships are not known yet
  let epoch = 0; // moves on every sign-in / sign-out: a late answer of an earlier state is ignored

  const set = (patch: Partial<SessionView>) => {
    v = { ...v, ...patch };
    deps.onView(v);
  };
  const persist = (user: UserDto, memberships: MembershipDto[], farmId: string | null) => {
    if (token) void store.save({ token, user, memberships, farmId });
  };

  async function refresh(): Promise<void> {
    if (!token || !v.user) return;
    const myEpoch = epoch;
    const gen = api.authGeneration();
    const stored = v.user;
    try {
      const me = await api.me();
      // a sign-in or sign-out while /me was on its way: its answer belongs to the earlier user
      if (myEpoch !== epoch || api.authGeneration() !== gen) return;
      if (me.user.id !== stored.id) {
        // the token belongs to someone else than the record says: trust none of it
        await signOut();
        return;
      }
      const want = v.farmId ?? wantedFarm;
      wantedFarm = null;
      const farmId = want && me.memberships.some((m) => m.farmId === want) ? want : null;
      api.setFarmId(farmId);
      set({ user: me.user, memberships: me.memberships, farmId });
      persist(me.user, me.memberships, farmId);
    } catch {
      /* offline: keep the stored session; a 401 signs out through the unauthorized handler */
    }
  }

  async function restore(): Promise<void> {
    const myEpoch = epoch;
    set({ restoring: true, restoreIssue: false });
    const r = await store.load();
    if (myEpoch !== epoch) return; // the user signed in or out while we were reading
    if (r.status === 'unreadable') {
      set({ restoring: false, restoreIssue: true });
      return;
    }
    if (r.status === 'none') {
      set({ restoring: false });
      return;
    }
    const s = r.session;
    token = s.token;
    api.setAuthToken(s.token);
    // the memberships come from a cache: the farm is kept only if the cache confirms it, otherwise /auth/me decides
    const farmOk = !!s.farmId && s.memberships.some((m) => m.farmId === s.farmId);
    wantedFarm = s.farmId;
    api.setFarmId(s.farmId); // requests may carry the stored farm already; the view shows it once the memberships agree
    set({ user: s.user, memberships: s.memberships, farmId: farmOk ? s.farmId : null, restoring: false });
    await refresh();
  }

  async function signIn(r: AuthResponse): Promise<void> {
    epoch++;
    const myEpoch = epoch;
    onReset();
    token = r.token;
    wantedFarm = null;
    api.setAuthToken(r.token);
    const farmId = r.memberships.length === 1 ? r.memberships[0].farmId : null;
    api.setFarmId(farmId);
    set({ user: r.user, memberships: r.memberships, farmId, restoring: false, signOutIssue: false, restoreIssue: false, saveIssue: null });
    const ok = await store.save({ token: r.token, user: r.user, memberships: r.memberships, farmId });
    if (ok || myEpoch !== epoch) return;
    // the record was not stored. A record of an earlier account may still exist: wipe it, so that a restart shows the login
    // screen instead of silently restoring someone else; if the wipe fails too, say that.
    const wiped = await store.clear();
    if (myEpoch !== epoch) return;
    set({ saveIssue: wiped.durable ? 'restartLogin' : 'oldMayReturn' });
  }

  async function runClear(): Promise<void> {
    const res = await store.clear();
    set({ signOutIssue: !res.durable });
  }

  async function signOut(): Promise<void> {
    epoch++;
    onReset();
    token = null;
    wantedFarm = null;
    api.setAuthToken(null);
    api.setFarmId(null);
    set({ user: null, memberships: [], farmId: null, restoring: false, restoreIssue: false, saveIssue: null });
    await runClear();
  }

  return {
    view: () => v,
    restore,
    signIn,
    signOut,
    refresh,
    retrySignOut: runClear,
    selectFarm(id) {
      wantedFarm = null;
      api.setFarmId(id);
      set({ farmId: id });
      if (v.user) persist(v.user, v.memberships, id);
    },
    changeFarm() {
      wantedFarm = null;
      api.setFarmId(null);
      set({ farmId: null });
      if (v.user) persist(v.user, v.memberships, null);
    },
  };
}
