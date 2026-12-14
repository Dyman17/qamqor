// The signed-in session: who is signed in, which farm, how it is stored. No React, no Expo: session.tsx renders this state
// and node --test runs the very same code with in-memory stores.
//
// Rules:
//  - a sign-in builds one coherent session (token, user, memberships, farm) and persists it exactly once;
//  - sign-out is durable (see sessionStore: marker first) and, when it is not, the user is told and may retry;
//  - a stored session that could not be READ is never deleted; the user may retry or sign in;
//  - a stored record without a binding (4fb5956 builds) is trusted only after /auth/me returns the same user id.
import type { AuthResponse, MembershipDto, UserDto } from '../types';
import type { SessionStore, StoredSession } from './sessionStore';

export interface SessionView {
  user: UserDto | null;
  memberships: MembershipDto[];
  farmId: string | null;
  /** the stored session is still being restored */
  restoring: boolean;
  /** false: an unbound stored record that /auth/me has not confirmed yet (offline); do not present it as confirmed */
  verified: boolean;
  /** the last sign-out may not survive a restart */
  signOutIssue: boolean;
  /** the stored session could not be read (storage error); it was not touched */
  restoreIssue: boolean;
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
  signIn(r: AuthResponse): void;
  signOut(): Promise<void>;
  selectFarm(id: string): void;
  changeFarm(): void;
  /** asks the server who the stored (unbound) session is */
  verify(): Promise<void>;
  /** repeat the clean-up of the last sign-out */
  retrySignOut(): Promise<void>;
}

const EMPTY: SessionView = { user: null, memberships: [], farmId: null, restoring: true, verified: true, signOutIssue: false, restoreIssue: false };

export function createSessionCore(deps: { store: SessionStore; api: CoreApi; onReset: () => void; onView: (v: SessionView) => void }): SessionCore {
  const { store, api, onReset } = deps;
  let v: SessionView = { ...EMPTY };
  let token: string | null = null;
  let unbound = false; // the stored record has no binding yet
  let epoch = 0; // moves on every sign-in / sign-out: a late restore answer of an earlier state is ignored

  const set = (patch: Partial<SessionView>) => {
    v = { ...v, ...patch };
    deps.onView(v);
  };
  const persist = (user: UserDto, memberships: MembershipDto[], farmId: string | null) => {
    if (token) void store.save({ token, user, memberships, farmId });
  };

  async function verify(): Promise<void> {
    if (!token || !v.user) return;
    const myEpoch = epoch;
    const gen = api.authGeneration();
    const stored = v.user;
    try {
      const me = await api.me();
      // a sign-in or sign-out while /me was on its way: its answer belongs to the earlier user
      if (myEpoch !== epoch || api.authGeneration() !== gen) return;
      if (unbound) {
        if (me.user.id !== stored.id) {
          // the snapshot belongs to someone else than the token (a mixed record): do not trust any of it
          await signOut();
          return;
        }
        const farmId = v.farmId;
        const ok = await store.bind({ token: token!, user: me.user, memberships: me.memberships, farmId });
        if (myEpoch !== epoch) return;
        if (ok) unbound = false;
        set({ user: me.user, memberships: me.memberships, verified: true });
        return;
      }
      set({ user: me.user, memberships: me.memberships, verified: true });
      persist(me.user, me.memberships, v.farmId);
    } catch {
      /* offline: keep the stored session; a 401 signs out through the unauthorized handler */
    }
  }

  async function restore(): Promise<void> {
    const myEpoch = epoch;
    set({ restoring: true, restoreIssue: false });
    const r = await store.loadResult();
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
    unbound = r.unbound;
    api.setAuthToken(s.token);
    const farmOk = !!s.farmId && s.memberships.some((m) => m.farmId === s.farmId);
    api.setFarmId(farmOk ? s.farmId : null);
    set({ user: s.user, memberships: s.memberships, farmId: farmOk ? s.farmId : null, restoring: false, verified: !r.unbound });
    await verify();
  }

  function signIn(r: AuthResponse): void {
    epoch++;
    onReset();
    token = r.token;
    unbound = false;
    api.setAuthToken(r.token);
    // one coherent session, persisted once: no intermediate state with the new token next to the old user
    const farmId = r.memberships.length === 1 ? r.memberships[0].farmId : null;
    api.setFarmId(farmId);
    set({ user: r.user, memberships: r.memberships, farmId, restoring: false, verified: true, signOutIssue: false, restoreIssue: false });
    persist(r.user, r.memberships, farmId);
  }

  async function runClear(): Promise<void> {
    const res = await store.clear();
    set({ signOutIssue: !res.durable });
  }

  async function signOut(): Promise<void> {
    epoch++;
    onReset();
    token = null;
    unbound = false;
    api.setAuthToken(null);
    api.setFarmId(null);
    set({ user: null, memberships: [], farmId: null, restoring: false, verified: true, restoreIssue: false });
    await runClear();
  }

  return {
    view: () => v,
    restore,
    signIn,
    signOut,
    verify,
    retrySignOut: runClear,
    selectFarm(id) {
      api.setFarmId(id);
      set({ farmId: id });
      if (v.user) persist(v.user, v.memberships, id);
    },
    changeFarm() {
      api.setFarmId(null);
      set({ farmId: null });
      if (v.user) persist(v.user, v.memberships, null);
    },
  };
}
