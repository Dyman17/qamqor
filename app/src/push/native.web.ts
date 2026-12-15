// The web export has no device push: every call answers "nothing here".
import type { SystemState, TokenResult } from './native';


export const CHANNEL_ID = 'breach';
export const ANDROID_PACKAGE = 'kz.qamqor.app';
export const pushSupported = (): boolean => false;
export const ensureChannel = async (_name: string): Promise<void> => {};
export const readSystem = async (): Promise<SystemState | null> => null;
export const askPermission = async (): Promise<boolean> => false;
export const deviceToken = async (): Promise<TokenResult> => ({ ok: false, reason: 'noGoogle' });
export const onTokenRotated = (_cb: (t: string) => void): (() => void) => () => {};
export const onNotificationTap = (_cb: (d: unknown) => void): (() => void) => () => {};
export const openAppSettings = async (): Promise<void> => {};
export const openChannelSettings = async (): Promise<void> => {};
