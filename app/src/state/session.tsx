import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { api } from '../services/api';
import { useI18n } from '../i18n/provider';
import { bannerFor, CHECKING_NOTICE_DELAY_MS, confirmedMode, createFarmMode, type Banner, type ModeState, type ModeWrite } from './farmMode';
import { createSessionStore, type StoredSession } from './sessionStore';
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
// storage unavailable: the session stays in memory (the store never throws)
const save = (s: StoredSession | null) => (s ? store.save(s) : store.clear());
export const SessionProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserDto | null>(null);
  const [memberships, setMemberships] = useState<MembershipDto[]>([]);
  const [farmId, setFarmId] = useState<string | null>(null);
  const { setTimeZone } = useI18n();
  const [restoring, setRestoring] = useState(true);
  const [modeState, setModeState] = useState<ModeState>({ kind: 'loading' });
  const [checkingSlow, setCheckingSlow] = useState(false);
  const [workerEdit, setWorkerEdit] = useState(false);
  const modeRef = React.useRef<ReturnType<typeof createFarmMode> | null>(null);
  if (!modeRef.current) modeRef.current = createFarmMode(setModeState);
  const mode = modeRef.current;
  const tokenRef = React.useRef<string | null>(null);
  const snapRef = React.useRef<{ user: UserDto; memberships: MembershipDto[] } | null>(null);

  const signOut = useCallback(() => {
    mode.reset();
    tokenRef.current = null;
    snapRef.current = null;
    save(null);
    api.setAuthToken(null);
    api.setFarmId(null);
    setUser(null);
    setMemberships([]);
    setFarmId(null);
  }, [mode]);

  const persist = useCallback((u: UserDto, m: MembershipDto[], fid: string | null) => {
    snapRef.current = { user: u, memberships: m };
    if (tokenRef.current) save({ token: tokenRef.current, user: u, memberships: m, farmId: fid });
  }, []);

  const selectFarm = useCallback((id: string) => {
    api.setFarmId(id);
    setFarmId(id);
    if (snapRef.current) persist(snapRef.current.user, snapRef.current.memberships, id);
  }, [persist]);

  const changeFarm = useCallback(() => {
    api.setFarmId(null);
    setFarmId(null);
    if (snapRef.current) persist(snapRef.current.user, snapRef.current.memberships, null);
  }, [persist]);

  const signIn = useCallback(
    (r: AuthResponse) => {
      mode.reset();
      tokenRef.current = r.token;
      api.setAuthToken(r.token);
      setUser(r.user);
      setMemberships(r.memberships);
      if (r.memberships.length === 1) {
        api.setFarmId(r.memberships[0].farmId);
        setFarmId(r.memberships[0].farmId);
        persist(r.user, r.memberships, r.memberships[0].farmId);
      } else {
        changeFarm();
        persist(r.user, r.memberships, null);
      }
    },
    [persist, changeFarm, mode],
  );

  // restore the stored session once, then refresh memberships from the server
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const s = await store.load();
        if (s && alive) {
          mode.reset();
          tokenRef.current = s.token;
          snapRef.current = { user: s.user, memberships: s.memberships };
          api.setAuthToken(s.token);
          setUser(s.user);
          setMemberships(s.memberships);
          if (s.farmId && s.memberships.some((m) => m.farmId === s.farmId)) {
            api.setFarmId(s.farmId);
            setFarmId(s.farmId);
          }
          const gen = api.authGeneration();
          try {
            const me = await api.me();
            // a sign-in or sign-out while /me was on its way: its answer belongs to the earlier user
            if (alive && api.authGeneration() === gen) {
              setUser(me.user);
              setMemberships(me.memberships);
              persist(me.user, me.memberships, s.farmId);
            }
          } catch {
            /* offline: keep the stored session; a 401 signs out via the handler */
          }
        }
      } catch {
        /* nothing stored */
      } finally {
        if (alive) setRestoring(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [persist]);

  const refreshMode = useCallback(() => {
    if (!farmId) return;
    const w = mode.begin('read');
    api
      .getFarm(farmId)
      .then((f) => {
        if (!w.commit(f.dataMode ?? 'REAL')) return;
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
    return {
      user,
      memberships,
      farmId,
      farm,
      role: farm?.role ?? null,
      isOwner: farm?.role === 'OWNER',
      canEditBoundaries: farm?.role === 'OWNER' || (farm?.role === 'WORKER' && workerEdit),
      restoring,
      dataMode: confirmedMode(modeState),
      modeState,
      banner: bannerFor(modeState, !!user && !!farm, checkingSlow),
      beginModeWrite: mode.begin,
      refreshMode,
      ready: !!user && !!farm,
      signIn,
      signOut,
      selectFarm,
      changeFarm,
    };
  }, [user, memberships, farmId, restoring, modeState, checkingSlow, mode, workerEdit, refreshMode, signIn, signOut, selectFarm, changeFarm]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
};

export function useSession(): Session {
  const v = useContext(Ctx);
  if (!v) throw new Error('SessionProvider missing');
  return v;
}
