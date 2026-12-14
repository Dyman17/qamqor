import type { AlertType, Gateway } from '../types';
import type { Headline } from './positionsHeadline';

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

const clock = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('ru-RU', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' });
};

/** Words for the honest headline; null when there is nothing to warn about (the app never shows a reassurance of its own). */
export function headlineWarning(h: Headline, parts: string[] = []): string | null {
  const c = h.counts;
  const when = h.since ? clock(h.since) : '';
  if (h.kind === 'unknown') {
    // what is known goes first: an animal OUTSIDE the zone is a fact, "positions unknown" is a caveat on the rest
    const out = parts.length ? [parts.join('. ') + '.', 'Положение животных неизвестно или устарело.'] : ['Положение животных неизвестно или устарело.'];
    const gwWhen = h.gatewaySince ? clock(h.gatewaySince) : '';
    const named = h.reasons.includes('gateway') && Boolean(h.gatewayName) && Boolean(gwWhen);
    if (h.reasons.includes('gateway')) out.push(named ? `База «${h.gatewayName}» не на связи с ${gwWhen}.` : 'База не на связи.');
    if (h.reasons.includes('stale')) out.push(`Нет свежих данных от ошейников: ${c.stale}.`);
    if (h.reasons.includes('critical') && !h.reasons.includes('gateway')) out.push('Есть активное критичное оповещение.');
    if (when && !(named && h.since === h.gatewaySince)) out.push(`Данные устарели с ${when}.`);
    return out.join(' ');
  }
  if (h.kind === 'partial') {
    const out = [`Подтверждено на месте: ${c.confirmed} из ${c.total}.`];
    if (c.noCollar) out.push(`Без ошейника: ${c.noCollar}.`);
    if (c.noPen) out.push(`Без загона: ${c.noPen}.`);
    return out.join(' ');
  }
  return null;
}
