// The phone side of the urgent notifications: Android permission, the "breach" channel, the device FCM token, taps on a notification.
// expo-notifications is loaded on first use and every call is guarded: a phone without Google services, a build without
// google-services.json or a platform that is not Android gets a plain answer, never a crash.
import { Linking, Platform } from 'react-native';
import { tokenFailure } from './tokenFailure';
import { withTimeout } from './timeout';

export const CHANNEL_ID = 'breach';
export const ANDROID_PACKAGE = 'kz.qamqor.app';

type Lib = typeof import('expo-notifications');
let lib: Promise<Lib | null> | null = null;
const load = (): Promise<Lib | null> => {
  if (Platform.OS !== 'android') return Promise.resolve(null);
  if (!lib) lib = import('expo-notifications').then((m) => m, () => null);
  return lib;
};

export const pushSupported = (): boolean => Platform.OS === 'android';

export interface SystemState {
  permission: 'granted' | 'denied' | 'undetermined';
  channelOff: boolean;
}

/** the name of the channel as Android lists it, in the app language */
export async function ensureChannel(name: string): Promise<void> {
  const n = await load();
  if (!n) return;
  try {
    await n.setNotificationChannelAsync(CHANNEL_ID, { name, importance: n.AndroidImportance.HIGH, vibrationPattern: [0, 300, 200, 300], showBadge: false });
  } catch {
    /* the channel is made again next time */
  }
}

export async function readSystem(): Promise<SystemState | null> {
  const n = await load();
  if (!n) return null;
  try {
    const p = await n.getPermissionsAsync();
    const ch = await n.getNotificationChannelAsync(CHANNEL_ID);
    return {
      permission: p.granted ? 'granted' : p.status === 'denied' ? 'denied' : 'undetermined',
      channelOff: !!ch && ch.importance === n.AndroidImportance.NONE,
    };
  } catch {
    return null;
  }
}

/** the system window; true = allowed */
export async function askPermission(): Promise<boolean> {
  const n = await load();
  if (!n) return false;
  try {
    const r = await n.requestPermissionsAsync();
    return !!r.granted;
  } catch {
    return false;
  }
}

/** FCM answers in a few seconds on a working network; 20 s is long enough for a slow steppe connection and short enough that the row never says "checking" for minutes. A timeout is a plain error: "failed" with a retry. */
export const TOKEN_TIMEOUT_MS = 20000;

export type TokenResult = { ok: true; token: string } | { ok: false; reason: 'noGoogle' | 'noFirebase' | 'error' };

/** the device FCM token. No Google Play services = noGoogle; anything else (for instance a build without google-services.json) = error */
export async function deviceToken(): Promise<TokenResult> {
  const n = await load();
  if (!n) return { ok: false, reason: 'noGoogle' };
  try {
    const t = await withTimeout(n.getDevicePushTokenAsync(), TOKEN_TIMEOUT_MS, null);
    if (!t) return { ok: false, reason: 'error' };
    return typeof t.data === 'string' && t.data.length >= 16 ? { ok: true, token: t.data } : { ok: false, reason: 'error' };
  } catch (e) {
    return { ok: false, reason: tokenFailure(String((e as Error)?.message ?? e)) };
  }
}

/** a rotated token: the callback gets the new one */
export function onTokenRotated(cb: (token: string) => void): () => void {
  let off = () => {};
  let dead = false;
  void load().then((n) => {
    if (!n || dead) return;
    const sub = n.addPushTokenListener((t) => typeof t.data === 'string' && cb(t.data));
    off = () => sub.remove();
  });
  return () => {
    dead = true;
    off();
  };
}

/** the data of a tapped notification: the one that started the app, and every later tap */
export function onNotificationTap(cb: (data: unknown) => void): () => void {
  let off = () => {};
  let dead = false;
  void load().then(async (n) => {
    if (!n || dead) return;
    n.setNotificationHandler({ handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }) });
    const sub = n.addNotificationResponseReceivedListener((r) => {
      cb(r.notification.request.content.data);
      n.clearLastNotificationResponse();
    });
    off = () => sub.remove();
    try {
      const last = await n.getLastNotificationResponseAsync();
      if (last && !dead) {
        cb(last.notification.request.content.data);
        n.clearLastNotificationResponse();
      }
    } catch {
      /* no cold-start tap */
    }
  });
  return () => {
    dead = true;
    off();
  };
}

export const openAppSettings = (): Promise<void> => Linking.openSettings().catch(() => {});
export const openChannelSettings = (): Promise<void> =>
  Linking.sendIntent('android.settings.CHANNEL_NOTIFICATION_SETTINGS', [
    { key: 'android.provider.extra.APP_PACKAGE', value: ANDROID_PACKAGE },
    { key: 'android.provider.extra.CHANNEL_ID', value: CHANNEL_ID },
  ]).catch(() => openAppSettings());

