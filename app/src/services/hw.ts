import type { AlertType, Gateway } from '../types';
import type { Headline } from './positionsHeadline';
import type { Fmt } from '../i18n/translate.ts';
import type { TFn } from '../i18n/types';

// Titles for every alert type; a type the app does not know yet gets a neutral line, never the raw key.
const ALERT_TITLES: Record<AlertType, string> = {
  GEOFENCE_BREACH: 'Вышло за границу',
  GEOFENCE_RETURN: 'Вернулось в границу',
  DEVICE_OFFLINE: 'Нет связи с ошейником',
  DEVICE_RESTORED: 'Связь восстановлена',
  SIGNAL_LIMIT_REACHED: 'Достигнут лимит сигналов',
  GPS_LOST: 'Потеряно GPS',
  GATEWAY_OFFLINE: 'База не на связи',
  GATEWAY_RESTORED: 'Связь с базой восстановлена',
  COLLAR_AUTONOMOUS: 'Ошейник работает автономно',
  CONFIG_STALE: 'Ошейник не подтвердил изменение загона',
  BATTERY_LOW: 'Низкий заряд ошейника',
};
export const KNOWN_ALERT_TYPES = Object.keys(ALERT_TITLES) as AlertType[];
export const isKnownAlertType = (type: string): type is AlertType => type in ALERT_TITLES;
export const alertTitle = (type: string): string => (isKnownAlertType(type) ? ALERT_TITLES[type] : 'Другое событие');
/** Alert filter chips: 'all', one per known type, 'other' for a type this version does not know. */
export type AlertFilter = 'all' | AlertType | 'other';
export const matchesAlertFilter = (type: string, f: AlertFilter): boolean => f === 'all' || (f === 'other' ? !isKnownAlertType(type) : type === f);

export const BACKHAUL_LABEL: Record<string, string> = { CELL: 'Сотовая сеть', WIFI: 'Wi-Fi', ETHERNET: 'Кабель (Ethernet)', UNKNOWN: 'Не определён' };
export const backhaulLabel = (b: Gateway['backhaul']): string => (b ? BACKHAUL_LABEL[b] ?? BACKHAUL_LABEL.UNKNOWN : '—');
export const GATEWAY_LINK_LABEL: Record<Gateway['linkStatus'], string> = { ONLINE: 'На связи', OFFLINE: 'Нет связи', NEVER_SEEN: 'Ещё не выходила на связь' };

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
