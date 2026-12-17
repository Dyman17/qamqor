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
  /** The most of a base's outage time that is NOT counted as silence of the collars behind it (so a dead base cannot hide a lost collar for ever). */
  gatewaySuppressMax: number;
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
    gatewaySuppressMax: pos(get('GATEWAY_SUPPRESS_MAX_SEC'), 7200),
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
 * The cadence a LoRa collar is KNOWN to keep: its SET_POLL_SECONDS value once the collar confirmed it (Device.pollSecOverride, written
 * by an EXECUTED command only), else the ordinary LoRa cadence. The HTTP `nextInterval` is NOT a source: it never reaches the collar over
 * the radio, so it says nothing about how often the collar transmits (it may be faster locally, e.g. 60 s outside the fence: that is fine).
 * Offline threshold, command TTL, `expectedIntervalSec` and the CONFIG_STALE age of a LoRa collar all derive from this.
 */
export function loraConfirmedCadenceSec(d: { pollSecOverride?: number | null } | null | undefined, t: TransportIntervals): number {
  const o = d?.pollSecOverride;
  return typeof o === 'number' && o > 0 ? o : t.loraNormal;
}

/**
 * Silence after which a collar is OFFLINE: the global threshold (3 x NORMAL_PING_INTERVAL_SEC = 900 s), but at least
 *  - LoRa: 3 x its confirmed cadence (loraConfirmedCadenceSec); the interval last answered over HTTP is ignored;
 *  - any other link: 3 x the interval last issued to it (it reaches that collar in the HTTP answer).
 */
export function deviceOfflineThresholdSec(
  d: { lastIssuedIntervalSec?: number | null; lastTransport?: string | null; pollSecOverride?: number | null } | null | undefined,
  get: EnvGet = fromProcessEnv,
): number {
  const missed = pos(get('OFFLINE_AFTER_MISSED_PINGS'), 3);
  const base = missed * pos(get('NORMAL_PING_INTERVAL_SEC'), 300);
  if (d?.lastTransport === 'LORA') return Math.max(base, missed * loraConfirmedCadenceSec(d, transportIntervals(get)));
  let t = base;
  if (d?.lastIssuedIntervalSec && d.lastIssuedIntervalSec > 0) t = Math.max(t, missed * d.lastIssuedIntervalSec);
  return t;
}

export interface Outage { from: number; to: number }

/**
 * How long a collar behind a base has been silent, in ms: the time since its last ping MINUS the time the base itself was down in
 * that stretch (the collar could not be heard then), but at most `capMs` of it. `closed` are the base's finished outages, `openFrom`
 * the start of the one that is still going (the last heartbeat), if any.
 *  - a short outage subtracts all of its time: collars that were healthy before it are not "silent" when the base returns (no storm);
 *  - the cap makes the exclusion finite: a base that never comes back, or flaps for hours, stops hiding a collar after `capMs`;
 *  - silence that happened while the base was up always counts (the old rule restarted the count at the base's return).
 */
export function collarSilenceMs(lastSeenMs: number, nowMs: number, closed: Outage[], openFrom: number | null, capMs: number): number {
  const overlap = (a: number, b: number) => Math.max(0, Math.min(b, nowMs) - Math.max(a, lastSeenMs));
  let down = 0;
  for (const o of closed) down += overlap(o.from, o.to);
  if (openFrom !== null) down += overlap(openFrom, nowMs);
  return Math.max(0, nowMs - lastSeenMs - Math.min(down, capMs));
}

/**
 * Max age (seconds) of a queued TEST_* command for a Wi-Fi collar: 2 x the interval it was last told (default 300) + 60 s,
 * at least 120 s, at most 900 s. An older one is expired instead of delivered when the collar comes back.
 */
export function testCommandTtlSec(d: { lastIssuedIntervalSec?: number | null } | null | undefined): number {
  const interval = d?.lastIssuedIntervalSec && d.lastIssuedIntervalSec > 0 ? d.lastIssuedIntervalSec : 300;
  return Math.min(900, Math.max(120, 2 * interval + 60));
}
