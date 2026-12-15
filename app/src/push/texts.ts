// The words of each state of the urgent notifications, for the settings row and for the alerts screen (next.md 4.2). Pure.
import type { TFn } from '../i18n/types';
import type { PushState } from './state';

export type PushTone = 'ok' | 'quiet' | 'warning' | 'offline' | 'danger';
export type PushAction = 'enable' | 'settings' | 'channel' | 'retry' | null;

export interface PushRowText {
  word: string;
  sub: string;
  tone: PushTone;
  action: PushAction;
}

export function pushRowText(s: PushState, t: TFn, farmName: string): PushRowText {
  switch (s) {
    case 'on': return { word: t('push.on.word'), sub: t('push.on.sub', { farm: farmName }), tone: 'ok', action: null };
    case 'off': return { word: t('push.off.word'), sub: t('push.off.sub'), tone: 'quiet', action: 'enable' };
    case 'denied': return { word: t('push.denied.word'), sub: '', tone: 'warning', action: 'settings' };
    case 'channelOff': return { word: t('push.channel.word', { name: t('push.channelName') }), sub: '', tone: 'warning', action: 'channel' };
    case 'noGoogle': return { word: t('push.nogoogle.word'), sub: t('push.nogoogle.sub'), tone: 'offline', action: null };
    case 'unavailable': return { word: t('push.unavail.word'), sub: t('push.unavail.sub'), tone: 'warning', action: null };
    case 'failed': return { word: t('push.failed.word'), sub: t('push.failed.sub'), tone: 'danger', action: 'retry' };
    default: return { word: t('push.checking'), sub: '', tone: 'quiet', action: null };
  }
}

/** the text on the alerts screen: a banner (they relied on it) or a quiet line */
export function pushAlertsText(s: PushState, t: TFn): { text: string; action: PushAction } | null {
  switch (s) {
    case 'on': return { text: t('push.line.on'), action: null };
    case 'off': return { text: t('push.line.off'), action: 'enable' };
    case 'noGoogle': return { text: t('push.line.nogoogle'), action: null };
    case 'denied': return { text: t('push.ban.denied'), action: 'settings' };
    case 'channelOff': return { text: t('push.ban.channel', { name: t('push.channelName') }), action: 'channel' };
    case 'unavailable': return { text: t('push.ban.unavail'), action: null };
    case 'failed': return { text: t('push.ban.failed'), action: 'retry' };
    default: return null;
  }
}
