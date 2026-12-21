import type { AlertItem, AlertType, Gateway } from '../types';
import type { Headline } from './positionsHeadline';
import type { Fmt } from '../i18n/translate.ts';
import type { Lang, MsgKey, TFn } from '../i18n/types';

// Titles for every alert type; a type the app does not know yet gets a neutral line, never the raw key.
const ALERT_TITLE_KEYS = {
  GEOFENCE_BREACH: 'alertType.GEOFENCE_BREACH',
  GEOFENCE_RETURN: 'alertType.GEOFENCE_RETURN',
  DEVICE_OFFLINE: 'alertType.DEVICE_OFFLINE',
  DEVICE_RESTORED: 'alertType.DEVICE_RESTORED',
  SIGNAL_LIMIT_REACHED: 'alertType.SIGNAL_LIMIT_REACHED',
  GPS_LOST: 'alertType.GPS_LOST',
  GATEWAY_OFFLINE: 'alertType.GATEWAY_OFFLINE',
  GATEWAY_RESTORED: 'alertType.GATEWAY_RESTORED',
  COLLAR_AUTONOMOUS: 'alertType.COLLAR_AUTONOMOUS',
  CONFIG_STALE: 'alertType.CONFIG_STALE',
  BATTERY_LOW: 'alertType.BATTERY_LOW',
  PROTECTION_WEAK: 'alertType.PROTECTION_WEAK',
} as const satisfies Record<AlertType, MsgKey>;
export const KNOWN_ALERT_TYPES = Object.keys(ALERT_TITLE_KEYS) as AlertType[];
export const isKnownAlertType = (type: string): type is AlertType => Object.prototype.hasOwnProperty.call(ALERT_TITLE_KEYS, type);
export const alertTitle = (t: TFn, type: string): string => t(isKnownAlertType(type) ? ALERT_TITLE_KEYS[type] : 'alertType.other');
/**
 * The line under an alert title. Animal and pen first; a base alert is worded from its own fields (name, last signal);
 * otherwise Russian shows the server's message (it is Russian), Kazakh shows nothing: the localized title is enough, never raw Russian.
 */
export function alertDetail(t: TFn, fmt: Fmt, lang: Lang, item: Pick<AlertItem, 'type' | 'animalName' | 'penName' | 'message' | 'gatewayName' | 'gatewayLastSeenAt'>): string {
  const who = [item.animalName, item.penName].filter(Boolean).join(' · ');
  if (who) return who;
  if (item.gatewayName) {
    // the name is shown exactly as the server gave it (it may already say "База"); the last signal is its own row on the detail, not repeated here
    if (item.type === 'GATEWAY_OFFLINE') return t('alerts.gw.offline', { name: item.gatewayName });
    if (item.type === 'GATEWAY_RESTORED') return t('alerts.gw.restored', { name: item.gatewayName });
  }
  return lang === 'ru' ? item.message : '';
}

/** Alert filter chips: 'all', one per known type, 'other' for a type this version does not know. */
export type AlertFilter = 'all' | AlertType | 'other';
export const matchesAlertFilter = (type: string, f: AlertFilter): boolean => f === 'all' || (f === 'other' ? !isKnownAlertType(type) : type === f);

const BACKHAUL_KEYS = { CELL: 'gw.bh.CELL', WIFI: 'gw.bh.WIFI', ETHERNET: 'gw.bh.ETHERNET', UNKNOWN: 'gw.bh.UNKNOWN' } as const;
export const backhaulLabel = (t: TFn, b: Gateway['backhaul']): string =>
  b ? t(Object.prototype.hasOwnProperty.call(BACKHAUL_KEYS, b) ? BACKHAUL_KEYS[b as keyof typeof BACKHAUL_KEYS] : 'gw.bh.UNKNOWN') : '—';
const LINK_KEYS = { ONLINE: 'gw.link.ONLINE', OFFLINE: 'gw.link.OFFLINE', NEVER_SEEN: 'gw.link.NEVER_SEEN' } as const;
export const gatewayLinkLabel = (t: TFn, s: string): string => t(Object.prototype.hasOwnProperty.call(LINK_KEYS, s) ? LINK_KEYS[s as keyof typeof LINK_KEYS] : 'gw.link.unknown');

/** Words for the honest headline; null when there is nothing to warn about (the app never shows a reassurance of its own). */
export function headlineWarning(h: Headline, parts: string[], t: TFn, fmt: Fmt): string | null {
  const c = h.counts;
  const when = h.since ? fmt.dateTime(h.since) : '';
  if (h.kind === 'unknown') {
    // what is known goes first: an animal OUTSIDE the zone is a fact, "positions unknown" is a caveat on the rest
    const out = parts.length ? [parts.join('. ') + '.', t('headline.unknown')] : [t('headline.unknown')];
    const gwWhen = h.gatewaySince ? fmt.dateTime(h.gatewaySince) : '';
    const named = h.reasons.includes('gateway') && Boolean(h.gatewayName) && Boolean(gwWhen);
    if (h.reasons.includes('gateway')) out.push(named ? t('headline.gatewayNamed', { name: h.gatewayName as string, when: gwWhen }) : t('headline.gateway'));
    if (h.reasons.includes('stale')) out.push(t('headline.stale', { n: c.stale }));
    if (h.reasons.includes('critical') && !h.reasons.includes('gateway')) out.push(t('headline.critical'));
    if (when && !(named && h.since === h.gatewaySince)) out.push(t('headline.since', { when }));
    return out.join(' ');
  }
  if (h.kind === 'partial') {
    const out = [t('headline.confirmed', { confirmed: c.confirmed, total: c.total })];
    if (c.noCollar) out.push(t('headline.noCollar', { n: c.noCollar }));
    if (c.noPen) out.push(t('headline.noPen', { n: c.noPen }));
    return out.join(' ');
  }
  return null;
}
