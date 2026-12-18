import { Platform } from 'react-native';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { api } from '../services/api';
import { useI18n } from '../i18n/provider';
import { bannerFor, CHECKING_NOTICE_DELAY_MS, confirmedMode, createFarmMode, type Banner, type ModeState, type ModeWrite } from './farmMode';
import { createSessionStore, KEYS } from './sessionStore';
import { createSessionCore, type SessionView } from './sessionCore';
import { secureKv } from './secureKv';
import { offline } from './offline';
import { runBeforeSignOut } from '../push/registry';
import { AuthResponse, DataMode, MembershipDto, Role, UserDto } from '../types';

interface Session {
  user: UserDto | null;
  memberships: MembershipDto[];
  farmId: string | null;
  farm: MembershipDto | null;
  role: Role | null;
  isOwner: boolean;
  /** boundary edit and group move: owner, or worker while the farm switch is on (server: PermissionsGuard) */
  canEditBoundaries: boolean;
  /** stored session is still being restored */
  restoring: boolean;
  /** the last sign-in could not be stored: it works now, but a restart needs a new login (or an older account may return) */
  saveIssue: 'restartLogin' | 'oldMayReturn' | null;
  /** the last sign-out may not survive an app restart: tell the user, offer a retry */
  signOutIssue: boolean;
  /** a sign-out waits for the store to report: the shell shows "signing out" instead of the login screen */
  signingOut: boolean;
  /** a login answer is accepted only under the epoch it was submitted in (logout while the form is open) */
  authEpoch: number;
  retrySignOut: () => void;
  /** the server gave this device a new token for the same user (logout-all): keep it and the memberships; the mode is read again */
  adoptSession: (r: AuthResponse) => Promise<boolean>;
  /** moves on adoptSession: what registered under the old token (push) runs again */
  tokenEpoch: number;
  /** re-read the memberships and the farm (the role and the farm switch): after a 403 FORBIDDEN_ROLE the buttons follow the server */
  refreshAccess: () => void;
  /** the stored session could not be read; it was not touched */
  restoreIssue: boolean;
  retryRestore: () => void;
  /** farm data mode as the server confirmed it; null while loading or after a failed first read (never assumed REAL) */
  dataMode: DataMode | null;
  modeState: ModeState;
  /** the mode notice of the shell: demo warning, or the neutral "mode not confirmed" notice; null = none.
   *  Independent of `saveIssue`: both can be visible together. */
  banner: Banner | null;
  /** a ticket for an async writer of the farm mode; there is no unguarded setter */
  beginModeWrite: (kind: 'read' | 'mutation') => ModeWrite;
  refreshMode: () => void;
  /** signed in and a farm is chosen (or the only one) */
  ready: boolean;
  signIn: (r: AuthResponse, opts?: { epoch: number }) => void;
  signOut: () => void;
  selectFarm: (id: string) => void;
  /** go back to the farm picker */
  changeFarm: () => void;
  /** the picker was opened from a farm: leave it and return to that farm */
  cancelChangeFarm: () => void;
  canCancelChangeFarm: boolean;
}

const Ctx = createContext<Session | null>(null);

const store = createSessionStore({
  secure: secureKv,
  plain: {
    get: (k) => AsyncStorage.getItem(k),
    set: (k, v) => AsyncStorage.setItem(k, v),
    remove: (k) => AsyncStorage.removeItem(k),
  },
});

export const SessionProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { setTimeZone } = useI18n();
  const [workerEdit, setWorkerEdit] = useState(false);
  const [modeState, setModeState] = useState<ModeState>({ kind: 'loading' });
  const [checkingSlow, setCheckingSlow] = useState(false);
  const modeRef = useRef<ReturnType<typeof createFarmMode> | null>(null);
  if (!modeRef.current) modeRef.current = createFarmMode(setModeState);
  const mode = modeRef.current;

  // the session state itself (sign-in, restore, sign-out, farm, storage) lives in sessionCore, which node tests run as it is
  const [view, setView] = useState<SessionView>({ user: null, memberships: [], farmId: null, previousFarmId: null, restoring: true, signOutIssue: false, restoreIssue: false, saveIssue: null, signingOut: false, epoch: 0, tokenEpoch: 0 });
  const coreRef = useRef<ReturnType<typeof createSessionCore> | null>(null);
  if (!coreRef.current) coreRef.current = createSessionCore({ store, api, onReset: () => mode.reset(), onView: setView, wipeSnapshots: offline ? () => (offline as NonNullable<typeof offline>).clearAll() : undefined });
  const core = coreRef.current;
  const { user, memberships, farmId, restoring } = view;

  useEffect(() => {
    void core.restore();
  }, [core]);

  // another tab / window changed the stored record (web): follow it
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.addEventListener) return;
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEYS.record || e.key === null) void core.sync();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [core]);

  const signIn = useCallback((r: AuthResponse, opts?: { epoch: number }) => void core.signIn(r, opts), [core]);
  const signOut = useCallback(() => {
    runBeforeSignOut();
    void core.signOut();
  }, [core]);
  const selectFarm = useCallback((id: string) => core.selectFarm(id), [core]);
  const changeFarm = useCallback(() => core.changeFarm(), [core]);
  const cancelChangeFarm = useCallback(() => core.cancelChangeFarm(), [core]);
  const retrySignOut = useCallback(() => void core.retrySignOut(), [core]);
  const retryRestore = useCallback(() => void core.restore(), [core]);

  const refreshMode = useCallback(() => {
    if (!farmId) return;
    const w = mode.begin('read');
    api
      .getFarm(farmId)
      .then((f) => {
        if (!w.commit(f.dataMode)) return; // obsolete, or a missing/unknown mode: not a confirmation
        setWorkerEdit(f.workerCanEditBoundaries === true);
        setTimeZone(f.timezone || null);
      })
      .catch(() => {
        w.fail();
      });
  }, [farmId, mode, setTimeZone]);

  // setAuthToken moved the generation: answers in flight were dropped, so the mode and the farm are read again
  const adoptSession = useCallback(
    async (r: AuthResponse) => {
      const ok = await core.replaceToken(r);
      if (ok) refreshMode();
      return ok;
    },
    [core, refreshMode],
  );
  const refreshAccess = useCallback(() => {
    void core.refresh();
    refreshMode();
  }, [core, refreshMode]);

  useEffect(() => {
    mode.reset();
    setWorkerEdit(false);
    setTimeZone(null);
    refreshMode();
    if (!farmId) return;
    const id = setInterval(refreshMode, 60000);
    return () => clearInterval(id);
  }, [farmId, refreshMode, mode]);

  // the "checking" notice appears only when the first answer is slow
  useEffect(() => {
    setCheckingSlow(false);
    if (modeState.kind !== 'loading' || !farmId) return;
    const id = setTimeout(() => setCheckingSlow(true), CHECKING_NOTICE_DELAY_MS);
    return () => clearTimeout(id);
  }, [modeState.kind, farmId]);

  useEffect(() => {
    api.setUnauthorizedHandler(signOut);
    return () => api.setUnauthorizedHandler(null);
  }, [signOut]);

  // the server says the user is no longer a member of the farm (403 FORBIDDEN_FARM): the private offline snapshot goes at once.
  // FORBIDDEN_ROLE (an owner-only button) keeps it: the worker still works offline.
  useEffect(() => {
    const snaps = offline;
    api.setFarmRevokedHandler(() => {
      if (snaps) void snaps.clearAll();
      // re-read the memberships: a farm that is really gone is left (the farm picker), a membership that is still there is kept
      void core.refresh();
    });
    return () => api.setFarmRevokedHandler(null);
  }, [core]);

  // remember the mode the server last confirmed, so an offline start knows which snapshot to open (never a guess, never REAL by default)
  const confirmed = confirmedMode(modeState);
  useEffect(() => {
    if (offline && user && farmId && confirmed) void offline.writeMode({ userId: user.id, farmId }, confirmed);
  }, [user?.id, farmId, confirmed]);

  const value = useMemo<Session>(() => {
    const farm = memberships.find((m) => m.farmId === farmId) || null;
    const ready = !!user && !!farm;
    return {
      user,
      memberships,
      farmId,
      farm,
      role: farm?.role ?? null,
      isOwner: farm?.role === 'OWNER',
      canEditBoundaries: farm?.role === 'OWNER' || (farm?.role === 'WORKER' && workerEdit),
      restoring,
      saveIssue: view.saveIssue,
      signOutIssue: view.signOutIssue,
      signingOut: view.signingOut,
      authEpoch: view.epoch,
      retrySignOut,
      adoptSession,
      tokenEpoch: view.tokenEpoch,
      refreshAccess,
      restoreIssue: view.restoreIssue,
      retryRestore,
      dataMode: confirmedMode(modeState),
      modeState,
      banner: bannerFor(modeState, ready, checkingSlow),
      beginModeWrite: mode.begin,
      refreshMode,
      ready,
      signIn,
      signOut,
      selectFarm,
      changeFarm,
      cancelChangeFarm,
      canCancelChangeFarm: !!view.previousFarmId && !farmId && memberships.some((m) => m.farmId === view.previousFarmId),
    };
  }, [user, memberships, farmId, restoring, view.saveIssue, view.signOutIssue, view.signingOut, view.epoch, view.restoreIssue, modeState, checkingSlow, mode, workerEdit, refreshMode, signIn, signOut, selectFarm, changeFarm, cancelChangeFarm, view.previousFarmId, retrySignOut, retryRestore, adoptSession, view.tokenEpoch, refreshAccess]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
};

export function useSession(): Session {
  const v = useContext(Ctx);
  if (!v) throw new Error('SessionProvider missing');
  return v;
}
