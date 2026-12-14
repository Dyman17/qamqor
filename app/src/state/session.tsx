import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { api } from '../services/api';
import { useI18n } from '../i18n/provider';
import { bannerFor, CHECKING_NOTICE_DELAY_MS, confirmedMode, createFarmMode, type Banner, type ModeState, type ModeWrite } from './farmMode';
import { createSessionStore } from './sessionStore';
import { createSessionCore, type SessionView } from './sessionCore';
import { secureKv } from './secureKv';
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
  /** false: the stored session is kept but /auth/me has not confirmed it yet (offline) */
  verified: boolean;
  /** the last sign-out may not survive an app restart: tell the user, offer a retry */
  signOutIssue: boolean;
  retrySignOut: () => void;
  /** the stored session could not be read; it was not touched */
  restoreIssue: boolean;
  retryRestore: () => void;
  retryVerify: () => void;
  /** farm data mode as the server confirmed it; null while loading or after a failed first read (never assumed REAL) */
  dataMode: DataMode | null;
  modeState: ModeState;
  /** the notice bar of the shell: demo warning, or the neutral "mode not confirmed" notice; null = none */
  banner: Banner | null;
  /** a ticket for an async writer of the farm mode; there is no unguarded setter */
  beginModeWrite: (kind: 'read' | 'mutation') => ModeWrite;
  refreshMode: () => void;
  /** signed in and a farm is chosen (or the only one) */
  ready: boolean;
  signIn: (r: AuthResponse) => void;
  signOut: () => void;
  selectFarm: (id: string) => void;
  /** go back to the farm picker */
  changeFarm: () => void;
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
  const [view, setView] = useState<SessionView>({ user: null, memberships: [], farmId: null, restoring: true, verified: true, signOutIssue: false, restoreIssue: false });
  const coreRef = useRef<ReturnType<typeof createSessionCore> | null>(null);
  if (!coreRef.current) coreRef.current = createSessionCore({ store, api, onReset: () => mode.reset(), onView: setView });
  const core = coreRef.current;
  const { user, memberships, farmId, restoring } = view;

  useEffect(() => {
    void core.restore();
  }, [core]);

  const signIn = useCallback((r: AuthResponse) => core.signIn(r), [core]);
  const signOut = useCallback(() => void core.signOut(), [core]);
  const selectFarm = useCallback((id: string) => core.selectFarm(id), [core]);
  const changeFarm = useCallback(() => core.changeFarm(), [core]);
  const retrySignOut = useCallback(() => void core.retrySignOut(), [core]);
  const retryRestore = useCallback(() => void core.restore(), [core]);
  const retryVerify = useCallback(() => void core.verify(), [core]);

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
      verified: view.verified,
      signOutIssue: view.signOutIssue,
      retrySignOut,
      restoreIssue: view.restoreIssue,
      retryRestore,
      retryVerify,
      dataMode: confirmedMode(modeState),
      modeState,
      banner: ready && !view.verified ? 'UNVERIFIED' : bannerFor(modeState, ready, checkingSlow),
      beginModeWrite: mode.begin,
      refreshMode,
      ready,
      signIn,
      signOut,
      selectFarm,
      changeFarm,
    };
  }, [user, memberships, farmId, restoring, view.verified, view.signOutIssue, view.restoreIssue, modeState, checkingSlow, mode, workerEdit, refreshMode, signIn, signOut, selectFarm, changeFarm, retrySignOut, retryRestore, retryVerify]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
};

export function useSession(): Session {
  const v = useContext(Ctx);
  if (!v) throw new Error('SessionProvider missing');
  return v;
}
