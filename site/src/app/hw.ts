import { t } from '../i18n';
import { ApiError, type AlertDto, type CfgRejectionDto, type PendingReason, type CommandRejectReason, type CommandState, type GatewayDto } from './api';
import { absTime, errText, fmtAt } from './common';
import { nowMs } from './clock';
import type { Headline } from './headline';

// ---- alert types (known ones get a title, icon and tone; a future type gets a neutral human line, never the raw key) ----
export const ALERT_TYPES = [
  'GEOFENCE_BREACH', 'GEOFENCE_RETURN', 'DEVICE_OFFLINE', 'DEVICE_RESTORED', 'SIGNAL_LIMIT_REACHED', 'GPS_LOST',
  'GATEWAY_OFFLINE', 'GATEWAY_RESTORED', 'COLLAR_AUTONOMOUS', 'CONFIG_STALE', 'BATTERY_LOW', 'PROTECTION_WEAK',
] as const;
export type KnownAlertType = (typeof ALERT_TYPES)[number];
const META: Record<KnownAlertType, { icon: string; tone: string }> = {
  GEOFENCE_BREACH: { icon: 'warning-circle', tone: 'danger' },
  GEOFENCE_RETURN: { icon: 'check-circle', tone: 'ok' },
  DEVICE_OFFLINE: { icon: 'wifi-slash', tone: 'offline' },
  DEVICE_RESTORED: { icon: 'wifi-high', tone: 'ok' },
  GPS_LOST: { icon: 'warning', tone: 'warning' },
  SIGNAL_LIMIT_REACHED: { icon: 'info', tone: 'info' },
  GATEWAY_OFFLINE: { icon: 'cloud-slash', tone: 'danger' },
  GATEWAY_RESTORED: { icon: 'broadcast', tone: 'ok' },
  COLLAR_AUTONOMOUS: { icon: 'cpu', tone: 'warning' },
  CONFIG_STALE: { icon: 'polygon', tone: 'warning' },
  BATTERY_LOW: { icon: 'battery-low', tone: 'warning' },
  PROTECTION_WEAK: { icon: 'shield-warning', tone: 'warning' },
};
export const isKnownAlert = (type: string): type is KnownAlertType => (ALERT_TYPES as readonly string[]).includes(type);
export const alertVisual = (type: string): { icon: string; tone: string } => (isKnownAlert(type) ? META[type] : { icon: 'info', tone: 'info' });
/** Card title ("Нет связи") */
export const alertTitle = (type: string): string => (isKnownAlert(type) ? t(`a.al.t.${type}` as 'a.al.t.GPS_LOST') : t('a.al.t.unknown'));
/** Short event phrase after the animal name ("пропала связь") */
export const alertEvent = (type: string): string => (isKnownAlert(type) ? t(`a.ov.ev.${type}` as 'a.ov.ev.GPS_LOST') : t('a.ov.ev.unknown'));
/** Alerts about a base open the Bases tab, the rest keep their usual targets */
/**
 * Body text of an alert in the user's language. The server message is Russian only, so a body is built from `type` + the structured data
 * of the DTO when that data is enough for a CORRECT text (animal name; for a breach also the coordinates); otherwise (other types, a queued
 * breach that is already over, missing data) the server message is shown as it is. Types that cannot be rendered yet and what they lack:
 * DEVICE_OFFLINE / DEVICE_RESTORED / COLLAR_AUTONOMOUS / CONFIG_STALE / BATTERY_LOW (the collar code, last signal time, counts, version,
 * reason, mV are not in the DTO), SIGNAL_LIMIT_REACHED (the signal level). GATEWAY_OFFLINE / GATEWAY_RESTORED are rendered from `gatewayName`
 * (+ `gatewayLastSeenAt`) when the server sends them.
 */
export function alertBody(a: Pick<AlertDto, 'type' | 'severity' | 'animalName' | 'lat' | 'lng' | 'message'> & { gatewayName?: string | null; gatewayLastSeenAt?: string | null }): string {
  // a base alert names the base (not an animal)
  if (a.type === 'GATEWAY_OFFLINE' && a.gatewayName) {
    const when = a.gatewayLastSeenAt ? absTime(a.gatewayLastSeenAt) : '';
    return when ? t('a.al.body.GATEWAY_OFFLINE', { name: a.gatewayName, time: when }) : t('a.al.body.GATEWAY_OFFLINE_NT', { name: a.gatewayName });
  }
  if (a.type === 'GATEWAY_RESTORED' && a.gatewayName) return t('a.al.body.GATEWAY_RESTORED', { name: a.gatewayName });
  const name = a.animalName;
  if (!name) return a.message;
  const coords = typeof a.lat === 'number' && typeof a.lng === 'number' && Number.isFinite(a.lat) && Number.isFinite(a.lng);
  // A WARNING breach is the "already over, from the base's queue" variant with another text: not rendered here.
  if (a.type === 'GEOFENCE_BREACH' && a.severity === 'CRITICAL' && coords) return t('a.al.body.GEOFENCE_BREACH', { name, lat: (a.lat as number).toFixed(4), lng: (a.lng as number).toFixed(4) });
  if (a.type === 'GEOFENCE_RETURN') return t('a.al.body.GEOFENCE_RETURN', { name });
  if (a.type === 'GPS_LOST') return t('a.al.body.GPS_LOST', { name });
  if (a.type === 'PROTECTION_WEAK') return t('a.al.body.PROTECTION_WEAK', { name });
  return a.message;
}
/** "Protection weakened since 14:05": only when the collar said so (true). false and unknown say nothing: "protection is fine" is never claimed. */
export const protWeakText = (c: { protectionWeak?: boolean | null; protectionWeakSince?: string | null }, zone: string): string | null => (c.protectionWeak === true && c.protectionWeakSince ? t('a.co.protWeak', { time: fmtAt(c.protectionWeakSince, zone) }) : null);
export const isGatewayAlert = (type: string): boolean => type === 'GATEWAY_OFFLINE' || type === 'GATEWAY_RESTORED';

// ---- collar link ----
export type Transport = 'WIFI' | 'LORA' | 'CELL';
export interface LinkInfo { transport: Transport | null; gatewayName: string | null; rssi: number | null; snr: number | null; lastHeardAt: string | null }
/**
 * The server sends the explicit `transport` (the link the collar last reported over); it wins. Only for an old server that sends nothing, a
 * collar that a base has heard is taken for a LoRa collar; otherwise the transport is unknown (null) and the UI says nothing about it. RSSI/SNR/base come from the base's own "heard" list.
 */
export function linkOf(deviceId: string, explicit: Transport | null | undefined, gateways: GatewayDto[] | null): LinkInfo {
  let best: { g: GatewayDto; h: GatewayDto['collarsHeard'][number] } | null = null;
  for (const g of gateways ?? []) {
    if (g.status === 'REVOKED') continue;
    for (const h of g.collarsHeard) if (h.deviceId === deviceId && (!best || Date.parse(h.lastHeardAt) > Date.parse(best.h.lastHeardAt))) best = { g, h };
  }
  const transport = explicit ?? (best ? 'LORA' : null);
  return { transport, gatewayName: best?.g.name ?? null, rssi: best?.h.rssi ?? null, snr: best?.h.snr ?? null, lastHeardAt: best?.h.lastHeardAt ?? null };
}
export const transportLabel = (x: Transport | null): string => (x ? t(`a.co.tr.${x}` as 'a.co.tr.LORA') : t('a.co.tr.unknown'));

// ---- fence in the collar ----
export type SyncView = { tone: 'ok' | 'warn' | 'off' | 'none'; key: 'serverOnly' | 'synced' | 'pending' | 'stale' | 'unknown' | 'neverApplied' | 'noFence' | 'notPrepared' | 'removalPending' | 'removalDone' | 'rejected' | 'removalRejected' | 'notBuildable' | 'configChanged' | 'expired'; reason?: CfgRejectionDto['reason'] };
/** A pending fence that a LIVE collar has not confirmed for this long is called "stale" [ПРОВЕРИТЬ: порог, нет данных с поля]. */
export const SYNC_STALE_MS = 30 * 60 * 1000;
export function syncView(s: { state: string; appliedAt: string | null; appliedVersion: number | null; removal?: 'PENDING' | 'CONFIRMED' | null; rejection?: CfgRejectionDto | null; serverOnly?: boolean; pendingReason?: PendingReason | null }, collarOnline: boolean, now = nowMs(), transport?: Transport | null): SyncView {
  if (s.state === 'SYNCED') return { tone: 'ok', key: 'synced' };
  // The collar REFUSED the current version: a fact, shown whether or not it is online. For a removal it says the old boundary may stay.
  if (s.rejection) return { tone: 'warn', key: s.state === 'NO_FENCE' ? 'removalRejected' : 'rejected', reason: s.rejection.reason };
  // The fence was removed after the collar had one: "not confirmed yet" and "confirmed" are different facts (an older server sends no `removal`).
  // Pass `transport` (null = never heard through a base): a collar that is not a LoRa one and never confirmed a config stores no polygon, so there is nothing to remove (a Wi-Fi collar's reads send no transport at all).
  if (s.state === 'NO_FENCE' && s.removal === 'PENDING' && s.appliedVersion === null && transport !== undefined && transport !== 'LORA') return { tone: 'none', key: 'noFence' };
  if (s.state === 'NO_FENCE' && s.removal === 'PENDING') return { tone: 'warn', key: 'removalPending' };
  if (s.state === 'NO_FENCE' && s.removal === 'CONFIRMED') return { tone: 'ok', key: 'removalDone' };
  if (s.state === 'NO_FENCE') return { tone: 'none', key: 'noFence' };
  // `serverOnly` (additive): a collar that never used a base and never confirmed a config; no confirmation is awaited (an older server just says PENDING).
  if (s.state === 'NOT_PREPARED') return { tone: 'none', key: s.serverOnly ? 'serverOnly' : 'notPrepared' };
  if (s.state !== 'PENDING') return { tone: 'none', key: 'unknown' };
  // the server's own verdict: the boundary cannot be turned into a collar config at all (waiting will not help, the pen has to be simplified)
  if (s.pendingReason === 'NOT_BUILDABLE') return { tone: 'warn', key: 'notBuildable' };
  if (!collarOnline) return { tone: 'off', key: 'unknown' };
  if (s.pendingReason === 'CONFIG_CHANGED') return { tone: 'warn', key: 'configChanged' };
  if (s.pendingReason === 'EXPIRED') return { tone: 'warn', key: 'expired' };
  const applied = s.appliedAt ? Date.parse(s.appliedAt) : NaN;
  if (s.appliedVersion === null) return { tone: 'warn', key: Number.isFinite(applied) ? 'stale' : 'neverApplied' };
  return { tone: 'warn', key: Number.isFinite(applied) && now - applied > SYNC_STALE_MS ? 'stale' : 'pending' };
}

// ---- LoRa poll-interval command ----
export const POLL_MIN = 60;
export const POLL_MAX = 3600;
/** "Executed" is only ever said for EXECUTED (the collar acknowledged it). An unknown future state is shown as "unknown", never as success. */
export const KNOWN_COMMAND_STATES = ['QUEUED', 'SENT', 'EXECUTED', 'EXPIRED', 'REJECTED', 'CANCELLED'];
export const commandWord = (s: CommandState | string): string => (KNOWN_COMMAND_STATES.includes(s) ? t(`a.cmd.${s}` as 'a.cmd.QUEUED') : t('a.cmd.unknown'));
/** Terminal states: nothing more will change. REJECTED = the collar refused it (not applied); CANCELLED = withdrawn before delivery. */
export const commandDone = (s: string): boolean => s === 'EXECUTED' || s === 'EXPIRED' || s === 'REJECTED' || s === 'CANCELLED';
/** The collar's reason for a REJECTED command; empty for an unknown (future) reason. */
export const commandRejectReason = (r: CommandRejectReason | string | undefined): string => (r === 'INVALID_ARGUMENT' || r === 'UNKNOWN_COMMAND' || r === 'EXPIRED' ? t(`a.cmd.reason.${r}` as 'a.cmd.reason.EXPIRED') : '');
/** The collar's reason for refusing a config; empty for an unknown (future) reason. */
export const configRejectReason = (r: string | undefined): string => (r === 'CRC' || r === 'LENGTH' || r === 'GEOMETRY' || r === 'VERSION' ? t(`a.co.rej.${r}` as 'a.co.rej.CRC') : '');

// ---- the honest herd headline (decision: headline.ts; words: here) ----
/** `parts` are the "Out of zone: 2" fragments; `fmt` formats an ISO time in the farm's zone. */
export function headlineText(h: Headline, parts: string[], fmt: (iso: string) => string): string {
  const when = h.since ? fmt(h.since) : '';
  const c = h.counts;
  if (h.kind === 'unknown') {
    // what is known goes first: an animal OUTSIDE the zone is a fact, "positions unknown" is a caveat on the rest
    const out = parts.length ? [parts.join('. ') + '.', t('a.ov.hl.unknown')] : [t('a.ov.hl.unknown')];
    const gwWhen = h.gatewaySince ? fmt(h.gatewaySince) : '';
    const named = h.reasons.includes('gateway') && Boolean(h.gatewayName) && Boolean(gwWhen);
    if (h.reasons.includes('gateway')) out.push(named ? t('a.ov.hl.gwNamed', { name: h.gatewayName as string, time: gwWhen }) : t('a.ov.hl.gw'));
    if (h.reasons.includes('stale')) out.push(t('a.ov.hl.stale', { n: c.stale }));
    if (h.reasons.includes('critical') && !h.reasons.includes('gateway')) out.push(t('a.ov.hl.crit'));
    if (when && !(named && h.since === h.gatewaySince)) out.push(t('a.ov.hl.since', { time: when }));
    return out.join(' ');
  }
  if (h.kind === 'issues') return parts.length ? parts.join('. ') + '.' : t('a.ov.hl.crit');
  if (h.kind === 'allInPlace') return t('a.ov.allOk');
  if (h.kind === 'noCollars') return t('a.ov.hl.noCollars');
  if (h.kind === 'noAnimals') return '';
  const out = [t('a.ov.hl.partial', { n: c.confirmed, total: c.total })];
  if (c.noCollar) out.push(t('a.ov.hl.noCollar', { n: c.noCollar }));
  if (c.noPen) out.push(t('a.ov.hl.noPen', { n: c.noPen }));
  return out.join(' ');
}

/** Errors of the hardware routes in the user's language (the server message is Russian only). */
export function hwErrText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'LORA_TEST_NOT_SUPPORTED') return t('a.co.loraNoTest');
    if (e.code === 'COMMAND_REQUIRES_LORA') return t('a.co.cmdNeedsLora');
    if (e.code === 'POLL_BELOW_MINIMUM') return t('a.co.pollBelow');
  }
  return errText(e);
}
