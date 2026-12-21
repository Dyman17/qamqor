// The urgent notifications of this phone: the person's choice, the Android state, the registration of the installation on the server.
// Nothing is asked of the person here: the system window opens only from enable(), called by the explanation screen.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { api, ApiError } from '../services/api';
import { useSession } from '../state/session';
import { useI18n } from '../i18n/provider';
import { newOperationId } from '../fence/save';
import { askPermission, deviceToken, ensureChannel, onTokenRotated, pushSupported, readSystem } from './native';
import { pushState, type PushFacts, type PushState } from './state';
import { setBeforeSignOut } from './registry';
import { putWithFreshId } from './installation';

const INST_KEY = 'qamqor.push.inst.v1';
// set when switching the notifications off (or signing out) could not reach the server: the next start / return to the app tries again
const UNREG_KEY = 'qamqor.push.unregister.v1';
const consentKey = (userId: string) => `qamqor.push.consent.v1.${userId}`;

interface PushCtx {
  state: PushState;
  /** the checking text is for a check slower than a second */
  consent: boolean;
  supported: boolean;
  /** the system window, then the registration; true = the notifications are asked for and allowed */
  enable(): Promise<boolean>;
  disable(): Promise<void>;
  retry(): void;
  recheck(): void;
}

const Ctx = createContext<PushCtx | null>(null);
export const usePush = (): PushCtx => {
  const c = useContext(Ctx);
  if (!c) throw new Error('usePush outside PushProvider');
  return c;
};

/** this phone's stored push installation id, or null when none was made yet (nothing is created) */
export async function storedInstallationId(): Promise<string | null> {
  try {
    const v = await AsyncStorage.getItem(INST_KEY);
    return v && /^[0-9a-f-]{36}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

async function installationId(): Promise<string> {
  try {
    const v = await AsyncStorage.getItem(INST_KEY);
    if (v && /^[0-9a-f-]{36}$/.test(v)) return v;
  } catch {
    /* a new id */
  }
  const id = newOperationId();
  try {
    await AsyncStorage.setItem(INST_KEY, id);
  } catch {
    /* kept in memory for this run */
  }
  return id;
}

/** Removes this installation from the server when an earlier removal failed. Returns after the attempt; a failure keeps the flag. */
async function flushUnregister(id: () => Promise<string>): Promise<void> {
  let pending = false;
  try {
    pending = (await AsyncStorage.getItem(UNREG_KEY)) === '1';
  } catch {
    /* unreadable = nothing known to retry */
  }
  if (!pending) return;
  try {
    await api.deletePushInstallation(await id());
  } catch (e) {
    if (!(e instanceof ApiError && (e.status === 404 || e.status === 405))) return; // still unreachable: the flag stays, the next start or return tries again
  }
  try {
    await AsyncStorage.removeItem(UNREG_KEY);
  } catch {
    /* the removal is repeated once more, harmless */
  }
}

/** forgets the stored installation id and keeps a new one */
async function newInstallationId(): Promise<string> {
  try {
    await AsyncStorage.removeItem(INST_KEY);
  } catch {
    /* the new id below replaces it */
  }
  return installationId();
}

export const PushProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, farmId, tokenEpoch } = useSession();
  const { t, lang } = useI18n();
  const userId = user?.id ?? null;
  const supported = pushSupported();
  const [facts, setFacts] = useState<PushFacts>({ consent: false, permission: null, channelOff: false, noGoogle: !supported, noFirebase: false, registration: 'none', available: null, busy: true });
  const gen = useRef(0);
  const langRef = useRef(lang);
  langRef.current = lang;
  const nameRef = useRef(t('push.channelName'));
  nameRef.current = t('push.channelName');
  const idRef = useRef<string | null>(null);
  const registered = useRef(false);

  const sync = useCallback(async () => {
    const my = ++gen.current;
    const live = () => my === gen.current;
    if (!userId || !farmId) return;
    if (!supported) {
      setFacts((f) => ({ ...f, noGoogle: true, busy: false }));
      return;
    }
    setFacts((f) => ({ ...f, busy: true }));
    await flushUnregister(async () => (idRef.current ??= await installationId()));
    if (!live()) return;
    let consent = false;
    try {
      consent = (await AsyncStorage.getItem(consentKey(userId))) === '1';
    } catch {
      /* no stored choice = off */
    }
    const sys = await readSystem();
    if (!live()) return;
    const base = { consent, permission: sys?.permission ?? null, channelOff: !!sys?.channelOff, noGoogle: false, noFirebase: false };
    if (!consent || sys?.permission === 'denied') {
      setFacts((f) => ({ ...f, ...base, registration: 'none', busy: false }));
      return;
    }
    await ensureChannel(nameRef.current);
    const tok = await deviceToken();
    if (!live()) return;
    if (!tok.ok) {
      setFacts((f) => ({ ...f, ...base, noGoogle: tok.reason === 'noGoogle', noFirebase: tok.reason === 'noFirebase', registration: tok.reason === 'error' ? 'failed' : 'none', busy: false }));
      return;
    }
    try {
      const id = (idRef.current ??= await installationId());
      // an id that belongs to another account (409 INSTALLATION_ID_TAKEN): a new one, once
      const { result: r } = await putWithFreshId(
        id,
        (i) => api.putPushInstallation(i, { token: tok.token, locale: langRef.current === 'kk' ? 'kk' : 'ru', consent: true }),
        async () => (idRef.current = await newInstallationId()),
      );
      registered.current = true;
      if (live()) setFacts((f) => ({ ...f, ...base, registration: 'ok', available: !!r.available, busy: false }));
    } catch (e) {
      // an older server has no /push routes: the phone is ready, the server does not send ("available: false")
      const missing = e instanceof ApiError && (e.status === 404 || e.status === 405);
      if (live()) setFacts((f) => ({ ...f, ...base, registration: missing ? 'ok' : 'failed', available: missing ? false : f.available, busy: false }));
    }
  }, [userId, farmId, supported, tokenEpoch]); // a new token (logout-all) = the registration is made again

  // at start, on a change of account or farm, on a language change (the locale of the installation), and when the app comes back
  useEffect(() => {
    void sync();
  }, [sync, lang]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => s === 'active' && void sync());
    return () => sub.remove();
  }, [sync]);
  useEffect(() => onTokenRotated(() => void sync()), [sync]);

  const disable = useCallback(async () => {
    if (!userId) return;
    try {
      await AsyncStorage.setItem(consentKey(userId), '0');
    } catch {
      /* the server record below still goes */
    }
    gen.current++;
    setFacts((f) => ({ ...f, consent: false, registration: 'none', busy: false }));
    // the server record must go too: if that fails the flag stays and the next start / return to the app retries (sync -> flushUnregister)
    try {
      await AsyncStorage.setItem(UNREG_KEY, '1');
    } catch {
      /* without the flag a failure below is only retried by the next switch-off */
    }
    try {
      const id = (idRef.current ??= await installationId());
      const tok = await deviceToken();
      if (tok.ok) await api.putPushInstallation(id, { token: tok.token, locale: langRef.current === 'kk' ? 'kk' : 'ru', consent: false });
      else await api.deletePushInstallation(id);
      await AsyncStorage.removeItem(UNREG_KEY);
    } catch {
      /* the local choice is already off; the flag asks the next sync to remove the record */
    }
  }, [userId]);

  const enable = useCallback(async () => {
    if (!userId || !supported) return false;
    await ensureChannel(nameRef.current);
    const ok = await askPermission();
    if (!ok) {
      // a refusal is their decision: consent stays false, nothing is stored
      await sync();
      return false;
    }
    try {
      await AsyncStorage.setItem(consentKey(userId), '1');
    } catch {
      /* the registration below still works for this run */
    }
    // the window just said yes: the rows below must not show the earlier reading ("denied" before the first question) or an idle "failed" while the registration runs
    setFacts((f) => ({ ...f, consent: true, permission: 'granted', ...(farmId ? { busy: true } : {}) }));
    await sync();
    return true;
  }, [userId, farmId, supported, sync]);

  // a sign-out removes this phone from the server first, while the token still works
  useEffect(() => {
    setBeforeSignOut(() => {
      if (!registered.current || !idRef.current) return;
      registered.current = false;
      // without the server answer the flag stays: the next sign-in start removes the record
      void api.deletePushInstallation(idRef.current).catch(() => AsyncStorage.setItem(UNREG_KEY, '1').catch(() => {}));
    });
    return () => setBeforeSignOut(null);
  }, []);

  const state = pushState(facts);
  const value = useMemo<PushCtx>(() => ({ state, consent: facts.consent, supported, enable, disable, retry: () => void sync(), recheck: () => void sync() }), [state, facts.consent, supported, enable, disable, sync]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
};
