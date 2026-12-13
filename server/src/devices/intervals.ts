/**
 * Ping / heartbeat cadence per transport (hardware-v1, docs/architecture/hardware-v1-system.md 2.8, with the
 * corrections of docs/architecture/lora-protocol.md: a LoRa interval is NEVER below 60 s).
 * Pure functions over an env reader, so the HTTP path (ConfigService) and the watcher (process.env) share them.
 */
export type EnvGet = (key: string) => string | undefined;
export const fromProcessEnv: EnvGet = (k) => process.env[k];

/** Hard floor of any LoRa interval, whatever the configuration or the base says. */
export const LORA_MIN_INTERVAL_SEC = 60;

const pos = (v: string | undefined, def: number): number => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isInteger(n) && n > 0 ? n : def;
};

export interface TransportIntervals {
  loraNormal: number;
  loraLive: number;
  /** Longest stretch of the accelerated mode (seconds), then back to loraNormal until the operator re-opens the map. */
  loraLiveMax: number;
  loraAlert: number;
  cellMin: number;
  heartbeat: number;
  gatewayMissed: number;
}

export function transportIntervals(get: EnvGet): TransportIntervals {
  return {
    loraNormal: Math.max(LORA_MIN_INTERVAL_SEC, pos(get('LORA_NORMAL_PING_INTERVAL_SEC'), 300)),
    loraLive: Math.max(LORA_MIN_INTERVAL_SEC, pos(get('LORA_LIVE_PING_INTERVAL_SEC'), 60)),
    loraLiveMax: pos(get('LORA_LIVE_MAX_SEC'), 600),
    loraAlert: Math.max(LORA_MIN_INTERVAL_SEC, pos(get('LORA_ALERT_PING_INTERVAL_SEC'), 60)),
    cellMin: pos(get('CELL_MIN_PING_INTERVAL_SEC'), 30),
    heartbeat: pos(get('GATEWAY_HEARTBEAT_INTERVAL_SEC'), 30),
    gatewayMissed: pos(get('GATEWAY_OFFLINE_AFTER_MISSED'), 3),
  };
}

/** LORA lower bound: max(60, gateway.minIntervalSec). */
export const loraFloor = (gatewayMinSec: number | null | undefined): number =>
  Math.max(LORA_MIN_INTERVAL_SEC, Number.isFinite(gatewayMinSec as number) ? (gatewayMinSec as number) : 0);

/**
 * nextInterval of a LoRa collar: live (while the map is open, capped by loraLiveMax) or the normal cadence
 * (the collar's SET_POLL override when it has one), shortened to the alert cadence while it is outside; never
 * below loraFloor.
 */
export function loraNextInterval(
  t: TransportIntervals,
  o: { gatewayMinSec?: number | null; live: boolean; outside: boolean; pollSecOverride?: number | null },
): number {
  const base = o.live ? t.loraLive : o.pollSecOverride && o.pollSecOverride > 0 ? o.pollSecOverride : t.loraNormal;
  return Math.max(loraFloor(o.gatewayMinSec), o.outside ? Math.min(base, t.loraAlert) : base);
}

/** A gateway without a heartbeat for this long is OFFLINE. */
export const gatewayOfflineAfterSec = (get: EnvGet): number => {
  const t = transportIntervals(get);
  return t.heartbeat * t.gatewayMissed;
};

/**
 * Silence after which a collar is OFFLINE: the global threshold (3 x NORMAL_PING_INTERVAL_SEC = 900 s), but at
 * least 3 x the interval last issued to it and, while it is on LoRa, 3 x LORA_NORMAL.
 */
export function deviceOfflineThresholdSec(
  d: { lastIssuedIntervalSec?: number | null; lastTransport?: string | null } | null | undefined,
  get: EnvGet = fromProcessEnv,
): number {
  const missed = pos(get('OFFLINE_AFTER_MISSED_PINGS'), 3);
  const base = missed * pos(get('NORMAL_PING_INTERVAL_SEC'), 300);
  let t = base;
  if (d?.lastIssuedIntervalSec && d.lastIssuedIntervalSec > 0) t = Math.max(t, missed * d.lastIssuedIntervalSec);
  if (d?.lastTransport === 'LORA') t = Math.max(t, missed * transportIntervals(get).loraNormal);
  return t;
}
