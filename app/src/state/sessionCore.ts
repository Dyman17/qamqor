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
  /** the farm the user left by "change farm": the picker may return to it without changing anything; null when none (first login, or a farm was chosen since) */
  previousFarmId: string | null;
  /** the stored session is still being restored */
  restoring: boolean;
  /** the last sign-out may not survive a restart */
  signOutIssue: boolean;
  /** the stored session could not be read (storage error); it was not touched */
  restoreIssue: boolean;
  /** the last sign-in could not be stored: restartLogin = sign in again after a restart; oldMayReturn = a previous account may reappear */
  saveIssue: SaveIssue;
  /** a sign-out is waiting for the store to report durable or failed: show "signing out", not the login screen yet */
  signingOut: boolean;
  /** moves on every sign-in, sign-out and change of identity: a login answer captured under an older value is refused */
  epoch: number;
  /** moves when the same user gets a new token (replaceToken): whatever registered with the old token must run again */
  tokenEpoch: number;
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
  /** `opts.epoch`: the epoch the form was submitted under; an answer of an earlier epoch (logout while the form was open) is refused */
  signIn(r: AuthResponse, opts?: { epoch: number }): Promise<void>;
  signOut(): Promise<void>;
  /** the SAME user got a new token (POST /auth/logout-all): the token and the memberships are replaced, nothing else is reset. false = not this session's user. */
  replaceToken(r: AuthResponse): Promise<boolean>;
  selectFarm(id: string): void;
  changeFarm(): void;
  /** leave the picker and return to the farm that was open before changeFarm (no-op when there is none or it is gone) */
  cancelChangeFarm(): void;
  /** asks the server for the current user and memberships (the record already names the user; this refreshes the rest) */
  refresh(): Promise<void>;
  /** follow the stored record (another tab changed it) */
  sync(): Promise<void>;
  /** repeat the clean-up of the last sign-out */
  retrySignOut(): Promise<void>;
}

const EMPTY: SessionView = { user: null, memberships: [], farmId: null, previousFarmId: null, restoring: true, signOutIssue: false, restoreIssue: false, saveIssue: null, signingOut: false, epoch: 0, tokenEpoch: 0 };

export function createSessionCore(deps: {
  store: SessionStore;
  api: CoreApi;
  onReset: () => void;
  onView: (v: SessionView) => void;
  /** deletes the private offline snapshot (records and key); `durable: false` = something may remain on the device. Never throws. */
  wipeSnapshots?: () => Promise<{ durable: boolean }>;
}): SessionCore {
  const { store, api, onReset } = deps;
  let v: SessionView = { ...EMPTY };
  let token: string | null = null;
  let wantedFarm: string | null = null; // the farm of the stored record while the memberships are not known yet
  let epoch = 0; // moves on every sign-in / sign-out: a late answer of an earlier state is ignored

  const set = (patch: Partial<SessionView>) => {
    v = { ...v, ...patch, epoch };
    deps.onView(v);
  };
  // a session whose sign-in could not be stored lives in memory only: nothing follows it into storage
  const memoryOnly = () => v.saveIssue !== null;
  // a following write never creates an identity: when the record is not this session's any more, the local session is stale
  const persist = (user: UserDto, memberships: MembershipDto[], farmId: string | null) => {
    if (!token || memoryOnly()) return;
    const myEpoch = epoch;
    void store.saveFollowing({ token, user, memberships, farmId }).then((r) => {
      if (r === 'stale' && myEpoch === epoch) void sync();
    });
  };

  /** the record is the truth: follow it when another tab / process changed it (storage event, or a refused background write) */
  async function sync(): Promise<void> {
    if (memoryOnly()) return;
    const myEpoch = epoch;
    const r = await store.load();
    if (myEpoch !== epoch || r.status === 'unreadable') return;
    if (r.status === 'none') {
      if (!token) return;
      epoch++; // the session ended elsewhere: end it here without touching the storage
      onReset();
      void deps.wipeSnapshots?.(); // its snapshots go with it
      token = null;
      wantedFarm = null;
      api.setAuthToken(null);
      api.setFarmId(null);
      set({ user: null, memberships: [], farmId: null, previousFarmId: null, restoring: false, saveIssue: null });
      return;
    }
    const s = r.session;
    if (token === s.token && v.user?.id === s.user.id) return;
    epoch++;
    onReset();
    token = s.token;
    api.setAuthToken(s.token);
    wantedFarm = s.farmId;
    api.setFarmId(s.farmId);
    const farmOk = !!s.farmId && s.memberships.some((m) => m.farmId === s.farmId);
    set({ user: s.user, memberships: s.memberships, farmId: farmOk ? s.farmId : null, restoring: false });
    await refresh();
  }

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

  async function signIn(r: AuthResponse, opts?: { epoch: number }): Promise<void> {
    if (opts && opts.epoch !== epoch) return; // the form was submitted under an earlier state
    epoch++;
    const myEpoch = epoch;
    onReset();
    token = r.token;
    wantedFarm = null;
    api.setAuthToken(r.token);
    const farmId = r.memberships.length === 1 ? r.memberships[0].farmId : null;
    api.setFarmId(farmId);
    set({ user: r.user, memberships: r.memberships, farmId, previousFarmId: null, restoring: false, signOutIssue: false, restoreIssue: false, saveIssue: null, signingOut: false });
    const ok = await store.save({ token: r.token, user: r.user, memberships: r.memberships, farmId });
    if (ok || myEpoch !== epoch) return;
    // the record was not stored. A record of an earlier account may still exist: wipe it, so that a restart shows the login
    // screen instead of silently restoring someone else; if the wipe fails too, say that.
    const wiped = await store.clear();
    if (myEpoch !== epoch) return;
    set({ saveIssue: wiped.durable ? 'restartLogin' : 'oldMayReturn' });
  }

  async function replaceToken(r: AuthResponse): Promise<boolean> {
    if (!v.user || r.user.id !== v.user.id) return false;
    const myEpoch = epoch;
    token = r.token;
    api.setAuthToken(r.token);
    const keep = v.farmId && r.memberships.some((m) => m.farmId === v.farmId) ? v.farmId : r.memberships.length === 1 ? r.memberships[0].farmId : null;
    api.setFarmId(keep);
    set({ user: r.user, memberships: r.memberships, farmId: keep, tokenEpoch: v.tokenEpoch + 1 });
    const ok = await store.save({ token: r.token, user: r.user, memberships: r.memberships, farmId: keep });
    if (myEpoch !== epoch) return true;
    if (ok) {
      if (v.saveIssue) set({ saveIssue: null });
      return true;
    }
    // the new token was not stored and the stored one is revoked now: wipe it, so a restart shows the login screen
    const wiped = await store.clear();
    if (myEpoch === epoch) set({ saveIssue: wiped.durable ? 'restartLogin' : 'oldMayReturn' });
    return true;
  }

  // Limit, recorded here and not fixable from the app: on Android the SecureStore module ignores a failed commit of a write, so
  // a "durable" answer from it can be wrong. The overwrite + delete + the pending state are the most the app can do.
  async function runClear(): Promise<void> {
    const myEpoch = epoch;
    set({ signingOut: true });
    // the offline snapshot goes with the session: started first (it drops pending snapshot writes at once), reported with the rest
    const wiping = deps.wipeSnapshots ? deps.wipeSnapshots().catch(() => ({ durable: false })) : Promise.resolve({ durable: true });
    const res = await store.clear();
    const snaps = await wiping;
    // a sign-in (or another sign-out) that began while the wipe was running owns the state now: this late answer must not touch it
    if (myEpoch !== epoch) return;
    set({ signOutIssue: !res.durable || !snaps.durable, signingOut: false });
  }

  async function signOut(): Promise<void> {
    epoch++;
    onReset();
    token = null;
    wantedFarm = null;
    api.setAuthToken(null);
    api.setFarmId(null);
    set({ user: null, memberships: [], farmId: null, previousFarmId: null, restoring: false, restoreIssue: false, saveIssue: null, signingOut: true });
    await runClear();
  }

  return {
    view: () => v,
    restore,
    signIn,
    signOut,
    replaceToken,
    refresh,
    sync,
    retrySignOut: runClear,
    selectFarm(id) {
      wantedFarm = null;
      api.setFarmId(id);
      set({ farmId: id, previousFarmId: null });
      if (v.user) persist(v.user, v.memberships, id);
    },
    changeFarm() {
      wantedFarm = null;
      api.setFarmId(null);
      set({ farmId: null, previousFarmId: v.farmId ?? v.previousFarmId });
      if (v.user) persist(v.user, v.memberships, null);
    },
    cancelChangeFarm() {
      const id = v.previousFarmId;
      if (!v.user || !id || v.farmId || !v.memberships.some((m) => m.farmId === id)) return;
      this.selectFarm(id);
    },
  };
}
