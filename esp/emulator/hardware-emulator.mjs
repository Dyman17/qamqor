// Hardware v1 emulator: N LoRa collars and ONE base against a server URL (docs/architecture/hardware-v1-system.md 1.3-1.7,
// lora-protocol.md). Node 22, no dependencies. Collars and base speak the REAL radio protocol v1 over a simulated air:
// binary frames, AES-128-CCM (fixed TEST keys), one uplink then at most one RX1 downlink, config transfer by BEGIN / fragment /
// COMMIT / CONFIG_ACK, no generic radio ack. The codec and the state machines live in lora-codec.mjs, lora-link.mjs, lora-sim.mjs.
// Time is virtual: nothing here sleeps for the length of an interval; the scenario advances a clock. A caller that controls the
// server's clock too (the Jest spec does) passes `advanceServer` / `serverTick`; against a plain server the steps that need
// server-side time (base offline, command expiry) are reported as SKIP, never as PASS.
//
//   node esp/emulator/hardware-emulator.mjs --url http://127.0.0.1:4000 --codes 11111111,22222222 \
//        --inside 43.65,51.157 --outside 43.6552,51.157 [--token <owner JWT> --farm <farmId>] [--seed 7]
//   The base key is read from QAMQOR_GATEWAY_KEY (or --gateway-key) and is never printed.
//
// Exit code 0 = no step FAILed. Non-local URLs are refused unless --allow-remote is given.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { crc32 } from './lora-codec.mjs';
import { BaseRadio, MemStore, SenderCounters } from './lora-link.mjs';
import { Air, BASE_ID, Collar, World, prng } from './lora-sim.mjs';

export { crc32, Collar, World, BaseRadio, Air, Air as Radio, prng };
const LOCAL_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

export function assertLocalUrl(url, allowRemote = false) {
  const u = new URL(url);
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Only http(s) URLs are supported');
  if (!LOCAL_HOSTS.has(u.hostname) && !allowRemote) {
    throw new Error(`Refusing non-local host ${u.hostname}: this tool emulates hardware and must not be pointed at a real server (pass --allow-remote to override)`);
  }
  return u.origin;
}

class Failure extends Error {}
class Skip extends Error {}
const check = (cond, msg) => { if (!cond) throw new Failure(msg); };

/** Virtual clock. `advanceServer(ms)` (optional) moves the server's clock by the same amount. */
export class VirtualClock {
  constructor(start = Date.now(), advanceServer = null) { this.t = start; this.advanceServer = advanceServer; }
  now() { return this.t; }
  async advance(ms) {
    this.t += ms;
    if (this.advanceServer) await this.advanceServer(ms);
  }
}

// ---------------------------------------------------------------- the operator (app) side
export class Operator {
  constructor({ baseUrl, token, farmId, fetchImpl }) { this.baseUrl = baseUrl; this.token = token; this.farmId = farmId; this.f = fetchImpl; }
  async call(method, path, body) {
    const r = await this.f(`${this.baseUrl}${path}`, {
      method, redirect: 'error',
      headers: { authorization: `Bearer ${this.token}`, 'x-farm-id': this.farmId, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  }
}

// ---------------------------------------------------------------- the base: HTTP side (gateway). The radio side is BaseRadio.
const NEW_FIELDS = /ackCmdStatus|ackCfgStatus|ackCfg|\backs\b/;
/** A sample older than this when it reaches the base is history: it goes out as `backfill` (never signals). */
export const BACKFILL_AFTER_SEC = 120;

export class Base {
  constructor({ baseUrl, key, fetchImpl, clock, onRateLimited }) {
    this.baseUrl = baseUrl; this.key = key; this.f = fetchImpl; this.clock = clock;
    this.onRateLimited = onRateLimited;
    this.internet = true; this.silent = false;
    this.queue = []; this.cache = new Map(); this.cfg = new Map(); this.heard = new Map();
    this.bootAt = clock.now(); this.lastHeartbeat = null;
    this.outcomes = []; this.deliveredOutcomes = new Set(); // radio outcomes (CMD_ACK / CONFIG_ACK) not yet accepted by HTTP
    this.unsupported = null; // set when the server answered 400 because it does not know the outcome fields yet
    this.stats = { forwarded: 0, backfilled: 0, queued: 0, dropped: 0, errors: [], heartbeats: 0, retransmits: 0, retryLater: 0, outcomesDelivered: 0, fieldsRejected: 0 };
  }

  headers() { return { 'content-type': 'application/json', authorization: `Bearer ${this.key}` }; }

  async http(method, path, body, extra = {}) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await this.f(`${this.baseUrl}${path}`, { method, redirect: 'error', headers: { ...this.headers(), ...extra }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const json = r.status === 304 ? null : await r.json().catch(() => null);
      if (r.status === 429) { await this.onRateLimited?.(json?.retryAfterSec ?? 60); continue; }
      const retryAfterSec = Number(r.headers?.get?.('retry-after') ?? json?.retryAfterSec);
      return { status: r.status, json, headers: r.headers, ...(r.status === 503 && Number.isFinite(retryAfterSec) && { retryAfterSec }) };
    }
    return { status: 429, json: null };
  }

  // ---- radio outcomes
  addOutcome(o) {
    if (this.deliveredOutcomes.has(o.key) || this.outcomes.some((x) => x.key === o.key)) return;
    this.outcomes.push(o);
  }
  /** The server does not know the new fields (400 naming them): a REPORTED state, never hidden. */
  rejectedNewFields(r) { return r.status === 400 && NEW_FIELDS.test(JSON.stringify(r.json?.message ?? r.json ?? '')); }
  markUnsupported(r, where) {
    this.stats.fieldsRejected++;
    this.unsupported ??= { where, status: r.status, message: [].concat(r.json?.message ?? []).join('; ').slice(0, 200), at: this.clock.now() };
  }
  /** A standalone entry carries the identity of the radio frame (bootId = txBootId, txSeq): the server confirms a config from it only with a bootId >= its last known one. */
  ackEntry(o) {
    const frame = { ...(o.bootId !== undefined && { bootId: o.bootId }), ...(o.txSeq !== undefined && { txSeq: o.txSeq }) };
    return o.kind === 'cmd'
      ? { code: o.code, ackCmd: o.ackCmd, ackCmdStatus: o.ackCmdStatus, ...(o.cfgVersion !== undefined && { cfgVersion: o.cfgVersion }), ...frame }
      : { code: o.code, ackCfg: o.ackCfg, ackCfgStatus: o.ackCfgStatus, ...(o.cfgVersion !== undefined && { cfgVersion: o.cfgVersion }), ...frame };
  }
  settle(list) {
    for (const o of list) { this.deliveredOutcomes.add(o.key); this.stats.outcomesDelivered++; }
    this.outcomes = this.outcomes.filter((x) => !list.includes(x));
  }

  /** What rides on the next telemetry POST of a collar: its oldest command outcome and its oldest config outcome (one operation each). */
  /** A REJECTED_VERSION outcome waits (a few minutes) for the STATUS that names the collar's applied version, then goes without it. */
  ready(o) { return o.holdUntil === undefined || this.clock.now() >= o.holdUntil; }
  attachFor(code) {
    if (this.unsupported) return this.outcomes.filter((o) => o.code === code && o.kind === 'cmd' && o.ackCmdStatus === 0).slice(0, 1); // legacy: only an applied command can be told (plain ackCmd)
    return ['cmd', 'cfg'].map((k) => this.outcomes.find((o) => o.code === code && o.kind === k && this.ready(o))).filter(Boolean);
  }

  // ---- uplink samples
  /** A TELEMETRY frame was received over the radio (decoded by BaseRadio). It is forwarded now or queued like during an outage. */
  async receiveUl(pkt, rssi, snr) {
    if (this.silent) return null; // the base is down
    const receivedAt = this.clock.now();
    this.heard.set(pkt.code, { code: pkt.code, rssi, snr, at: receivedAt });
    const sampleAgeSec = pkt.sampleTimeMs !== undefined ? (receivedAt - pkt.sampleTimeMs) / 1000 : 0;
    // a sample without valid UTC has an UNKNOWN age: it is history by definition (never fresh, never a signal), and its age is not invented
    const entry = { pkt: { ...pkt, rssi, snr }, receivedAt, late: sampleAgeSec > BACKFILL_AFTER_SEC || pkt.timeValid === false };
    this.lastEntry = entry;
    // A 503 (PACKET_IN_PROGRESS: the server is still processing a copy of this very packet, Retry-After says when to ask again) or a
    // failed request is NOT the end of the packet: it stays in the queue and goes out with the next flush (oldest first, marked
    // backfill), exactly as during an internet outage. Any other answer settles it (200 = done; 4xx = the server will never take it).
    if (this.internet) {
      const r = await this.forward(entry);
      if (r.status !== 503 && r.status !== 0) return;
      this.stats.retryLater++;
      this.pendingRetry = true; // the next heartbeat (the base's own timer) sends the queue again
      if (r.retryAfterSec) this.retryAfterSec = r.retryAfterSec;
    }
    if (this.queue.length >= 200) { this.queue.shift(); this.stats.dropped++; this.queue.push(entry); }
    else { this.queue.push(entry); this.stats.queued++; }
  }

  body(entry, backfill, attach = [], legacy = false) {
    const { pkt } = entry;
    const ref = pkt.sampleTimeMs ?? entry.receivedAt; // the sample's own time: it may have waited on the collar, then on the base
    const cmd = attach.find((o) => o.kind === 'cmd'), cfg = attach.find((o) => o.kind === 'cfg');
    return {
      code: pkt.code, transport: 'LORA', rssi: pkt.rssi, snr: pkt.snr, seq: pkt.seq, bootId: pkt.bootId,
      ...(pkt.latitude !== undefined && { latitude: pkt.latitude, longitude: pkt.longitude, accuracy: pkt.accuracy }),
      ...(pkt.cfgVersion !== undefined && { cfgVersion: pkt.cfgVersion }),
      ...(cmd && (legacy ? { ackCmd: cmd.ackCmd } : { ackCmd: cmd.ackCmd, ackCmdStatus: cmd.ackCmdStatus })),
      ...(cfg && !legacy && { ackCfg: cfg.ackCfg, ackCfgStatus: cfg.ackCfgStatus }),
      ...(pkt.ackCmd != null && !cmd && { ackCmd: pkt.ackCmd }),
      ...(pkt.autonomous && { autonomous: true }), ...(pkt.events?.length && { events: pkt.events }),
      ...(pkt.timeValid === false ? { timeValid: false } : { ageSec: Math.min(86400, Math.max(0, Math.round((this.clock.now() - ref) / 1000))) }),
      ...(backfill && { backfill: true }),
    };
  }

  async forward(entry, { backfill = false } = {}) {
    const history = backfill || entry.late === true;
    let attach = history ? [] : this.attachFor(entry.pkt.code);
    let r = await this.http('POST', '/api/v1/device/telemetry', this.body(entry, history, attach, !!this.unsupported));
    if (attach.length && this.rejectedNewFields(r)) {
      this.markUnsupported(r, 'telemetry');
      // Compatibility with a server that predates the fields: an APPLIED command still rides as the plain `ackCmd` (= applied);
      // a rejection or a config outcome is NOT sent (it would be read as success) and stays queued.
      attach = attach.filter((o) => o.kind === 'cmd' && o.ackCmdStatus === 0);
      r = await this.http('POST', '/api/v1/device/telemetry', this.body(entry, history, attach, true));
    }
    if (r.status !== 200) { if (r.status !== 503) this.stats.errors.push({ status: r.status, code: r.json?.code ?? null, seq: entry.pkt.seq }); return r; }
    this.settle(attach);
    if (history) this.stats.backfilled++; else this.stats.forwarded++;
    if (!history) {
      const prev = this.cache.get(entry.pkt.code) ?? {};
      this.cache.set(entry.pkt.code, { ...prev, nextInterval: r.json.nextInterval, command: r.json.command ?? prev.command, cfgVersion: r.json.cfg?.version ?? prev.cfgVersion, clear: r.json.cfg ? r.json.cfg.cleared === true : prev.clear, seq: entry.pkt.seq, reply: r.json });
    }
    return r;
  }

  /** The same packet again (HTTP retry, double forward): the server must not count it twice. */
  async retransmit(entry, { backfill = false } = {}) { this.stats.retransmits++; return this.http('POST', '/api/v1/device/telemetry', this.body(entry, backfill)); }

  /** Internet is back: queued packets go out oldest first, marked backfill. */
  async flush() {
    let sent = 0;
    while (this.queue.length) {
      const entry = this.queue[0];
      const r = await this.forward(entry, { backfill: true });
      if (r.status >= 500 || r.status === 0) break; // keep it for the next try
      this.queue.shift(); sent++;
    }
    return sent;
  }

  async heartbeat() {
    if (this.silent || !this.internet) return null;
    const now = this.clock.now();
    const heard = [...this.heard.values()].map((h) => ({ code: h.code, rssi: h.rssi, snr: h.snr, ageSec: Math.round((now - h.at) / 1000) }));
    const mk = (acks) => ({
      firmwareVersion: 'emu-1.0', backhaul: 'ETHERNET', uptimeSec: Math.round((now - this.bootAt) / 1000),
      queueDepth: this.queue.length, clockSkewMs: 0, heard, unknownHeard: [], ...(acks.length && { acks: acks.map((o) => this.ackEntry(o)) }),
    });
    let sending = this.unsupported ? [] : this.outcomes.filter((o) => this.ready(o)).slice(0, 20);
    let r = await this.http('POST', '/api/v1/gateway/heartbeat', mk(sending));
    if (sending.length && this.rejectedNewFields(r)) {
      this.markUnsupported(r, 'heartbeat');
      sending = [];
      r = await this.http('POST', '/api/v1/gateway/heartbeat', mk([]));
    }
    this.lastHeartbeat = { at: now, status: r.status, json: r.json };
    if (r.status !== 200) return r;
    this.settle(sending); // accepted by HTTP: the outcome is delivered, retried until now
    this.stats.heartbeats++;
    if (this.pendingRetry) { await this.flush(); this.pendingRetry = this.queue.length > 0; }
    for (const code of Object.keys(Object.fromEntries(this.cache))) { const c = this.cache.get(code); if (c.command) delete c.command; }
    // The remaining lifetime comes from the server's own clock: the base clock (virtual here) may differ from it.
    const serverNow = Date.parse(r.json.serverTime);
    const localExpiry = (iso) => new Date(now + (Date.parse(iso) - serverNow)).toISOString();
    for (const p of r.json.pending) {
      const c = this.cache.get(p.code) ?? {};
      this.cache.set(p.code, { ...c, command: { id: p.commandId, type: p.type, seq: p.cmdSeq, argument: p.argument, expiresAt: localExpiry(p.expiresAt) } });
    }
    for (const n of r.json.nextIntervals) this.cache.set(n.code, { ...(this.cache.get(n.code) ?? {}), nextInterval: n.sec });
    for (const ch of r.json.cfgChanged) {
      const c = this.cache.get(ch.code) ?? {};
      this.cache.set(ch.code, { ...c, cfgVersion: ch.cfgVersion, clear: ch.clear === true, offeredAt: now }); // clear: the fence was removed (radio CONFIG_CLEAR 0x15)
    }
    return r;
  }

  /** GET /device/geofence with If-None-Match; keeps the blob the base will cut into 229-byte radio fragments. */
  async fetchConfig(code) {
    const have = this.cfg.get(code);
    const r = await this.http('GET', `/api/v1/device/geofence?code=${code}`, undefined, have?.etag ? { 'if-none-match': have.etag } : {});
    if (r.status === 304) return have;
    check(r.status === 200, `GET /device/geofence ${r.status}`);
    if (!r.json.blob) { this.cfg.delete(code); return null; }
    const bytes = Buffer.from(r.json.blob.base64, 'base64');
    const cfg = { etag: r.headers.get('etag'), version: r.json.configVersion, bytes, size: r.json.blob.sizeBytes, crc: parseInt(r.json.blob.crc32, 16) };
    this.cfg.set(code, cfg);
    return cfg;
  }
}

// ---------------------------------------------------------------- the scenario
/**
 * opts: baseUrl, gatewayKey, codes[], points {inside, outside} ({lat, lng}), seed, fetchImpl, now (ms),
 *       operator {token, farmId, geofenceId?} | null, advanceServer(ms), serverTick(), onRateLimited(sec),
 *       throttleHeartbeats (CLI: true)
 */
export async function runScenario(opts) {
  const baseUrl = assertLocalUrl(opts.baseUrl, opts.allowRemote);
  if (!opts.gatewayKey) throw new Error('A gateway key is required (QAMQOR_GATEWAY_KEY)');
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const clock = new VirtualClock(opts.now ?? Date.now(), opts.advanceServer ?? null);
  const seed = opts.seed ?? 1;
  const rnd = prng(seed);
  const air = new Air(seed + 1, { ulLoss: 0, dlLoss: 0 });
  const base = new Base({ baseUrl, key: opts.gatewayKey, fetchImpl, clock, onRateLimited: opts.onRateLimited ?? (async (s) => { await new Promise((r) => setTimeout(r, s * 1000)); }) });
  const baseStore = new MemStore(); SenderCounters.provision(baseStore);
  const radio = new BaseRadio({ baseId: BASE_ID, store: baseStore, clock, http: base });
  const trace = []; trace.t0 = clock.now();
  const collars = opts.codes.map((code) => new Collar({ code, radio: air, base: radio, clock, rnd, trace }));
  const world = new World({ clock, base, radio, collars, air, pos: opts.points, throttleHeartbeats: opts.throttleHeartbeats === true, trace });
  const op = opts.operator ? new Operator({ baseUrl, token: opts.operator.token, farmId: opts.operator.farmId, fetchImpl }) : null;
  const canServerTime = typeof opts.advanceServer === 'function' && typeof opts.serverTick === 'function';
  const [c0, c1 = c0] = collars;
  const dev = (c) => `QAM-${c.code}`;
  const steps = []; const metrics = {};
  const t0 = clock.now();

  const run = async (name, fn, { needs = [] } = {}) => {
    const missing = [];
    if (needs.includes('operator') && !op) missing.push('operator token');
    if (needs.includes('serverTime') && !canServerTime) missing.push('server clock control');
    if (needs.includes('twoCollars') && collars.length < 2) missing.push('a second collar');
    if (missing.length) { steps.push({ name, status: 'SKIP', detail: `needs ${missing.join(', ')}` }); return; }
    try { const detail = await fn(); steps.push({ name, status: 'PASS', detail: detail ?? '' }); }
    catch (e) {
      if (e instanceof Skip) steps.push({ name, status: 'SKIP', detail: e.message });
      else steps.push({ name, status: 'FAIL', detail: e instanceof Failure ? e.message : `${e.name}: ${e.message}` });
    }
  };
  const listAlerts = async (qs) => { const r = await op.call('GET', `/api/v1/alerts?${qs}`); check(r.status === 200, `GET /alerts ${r.status}`); return Array.isArray(r.json) ? r.json : r.json.items; };
  const alertsOf = async (type) => (await listAlerts(`status=ACTIVE&type=${type}`)).filter((a) => a.type === type && a.status === 'ACTIVE');
  const allAlerts = async (type) => (await listAlerts(`type=${type}`)).filter((a) => a.type === type);
  const rowCount = async (c) => { const r = await op.call('GET', `/api/v1/device/telemetry?code=${c.code}&limit=50`); check(r.status === 200, `GET /device/telemetry ${r.status}`); return r.json.totalRecentPackets; };
  const device = async (c) => { const r = await op.call('GET', `/api/v1/devices/${dev(c)}`); check(r.status === 200, `GET /devices ${r.status}`); return r.json; };
  const cmdState = async (c, id) => { const r = await op.call('GET', `/api/v1/devices/${dev(c)}/commands/${id}`); check(r.status === 200, `GET command ${r.status}`); return r.json; };
  const zoneOf = (c) => base.cache.get(c.code)?.reply?.zone;
  /** Never an uplink sooner than 60 s after the previous one of the same collar (the protocol's accelerated floor). */
  const pingNow = async (c, pos) => {
    if (c.lastTxStart !== null && c.lastTxStart + 60_000 > clock.now()) await clock.advance(c.lastTxStart + 60_000 - clock.now());
    return world.pingNow(c, pos);
  };
  const untilDue = async (c) => { if (c.nextDueAt > clock.now()) await clock.advance(c.nextDueAt - clock.now()); };
  const DL_TYPES = new Set([0x10, 0x11, 0x12, 0x15, 0x20]); // the ONLY downlinks that exist: config steps and commands

  // 1 ------------------------------------------------------------------ heartbeat
  await run('heartbeat: link state, intervals for every collar', async () => {
    const r = await base.heartbeat();
    check(r && r.status === 200, `heartbeat answered ${r?.status}`);
    check(r.json.heartbeatIntervalSec === 30, `heartbeatIntervalSec ${r.json.heartbeatIntervalSec}`);
    for (const c of collars) {
      const n = r.json.nextIntervals.find((x) => x.code === c.code);
      check(n, `no interval for ${c.code}`); check(n.sec >= 60, `LoRa interval ${n.sec} s is under 60 s`);
    }
    return `heartbeat every ${r.json.heartbeatIntervalSec} s, intervals ${r.json.nextIntervals.map((n) => n.sec).join('/')} s`;
  });

  // 2 ------------------------------------------------------------------ regular pings (+ initial config transfer over the radio)
  await run('regular pings: real frames, no radio ack, config installed by BEGIN/fragments/COMMIT', async () => {
    const results = await world.run(11 * 60);
    for (const c of collars) {
      check(c.stats.uplinks >= 3, `${c.code}: only ${c.stats.uplinks} uplinks`);
      check(c.stats.kinds.TELEMETRY >= 1 && c.stats.kinds.CONFIG_ACK === 1, `${c.code}: uplinks ${JSON.stringify(c.stats.kinds)}`);
      check(c.pollSec === 300, `${c.code}: poll ${c.pollSec} s, expected 300`);
      check(c.link.hasCfg && c.cfgVersion > 0, `${c.code}: no config installed (${JSON.stringify(c.stats.rx)})`);
      check(c.minGapSec >= 60, `${c.code}: two uplinks ${c.minGapSec} s apart`);
    }
    check(results.every((x) => x.r.downlinkType === null || x.r.downlinkType === undefined || DL_TYPES.has(x.r.downlinkType)), 'a downlink that is not a config step or a command was sent');
    check(base.stats.errors.length === 0, `base got errors: ${JSON.stringify(base.stats.errors[0])}`);
    check(collars.every((c) => zoneOf(c) === 'GREEN'), `zone ${collars.map(zoneOf)} expected GREEN`);
    return `${results.length} cycles, uplinks ${collars.map((c) => c.stats.uplinks).join('/')}, config v${collars.map((c) => c.cfgVersion).join('/')} installed over ${radio.stats.downlinks} downlinks, poll 300 s`;
  });

  // 3 ------------------------------------------------------------------ crossing the border
  await run('border crossing: RED, collar cadence 60 s on its own fence, back to normal', async () => {
    await untilDue(c0);
    c0.at = opts.points.outside;
    await pingNow(c0); check(zoneOf(c0) === 'RED', `zone ${zoneOf(c0)} outside the border`);
    check(base.cache.get(c0.code).nextInterval === 60, `server answered interval ${base.cache.get(c0.code).nextInterval}, expected 60`);
    if (op) {
      const animal = (await device(c0)).animalId;
      check((await alertsOf('GEOFENCE_BREACH')).some((a) => a.animalId === animal), 'no GEOFENCE_BREACH alert');
    }
    check(Math.abs(c0.nextDueAt - c0.lastTxStart - 60_000) < 1, `collar next uplink in ${(c0.nextDueAt - c0.lastTxStart) / 1000} s while outside, expected 60`);
    await untilDue(c0); await pingNow(c0);
    c0.at = opts.points.inside;
    await untilDue(c0); await pingNow(c0); check(zoneOf(c0) === 'GREEN', `zone ${zoneOf(c0)} after return`);
    check(c0.nextDueAt - c0.lastTxStart === c0.pollSec * 1000, `collar next uplink in ${(c0.nextDueAt - c0.lastTxStart) / 1000} s, expected ${c0.pollSec}`);
    if (op) check((await alertsOf('GEOFENCE_BREACH')).length === 0, 'breach alert still ACTIVE after the return');
    return 'RED -> 60 s -> GREEN -> normal cadence';
  });

  // 4 ------------------------------------------------------------------ packet loss
  await run('packet loss: lost and duplicated uplinks, no duplicates at the server, collar recovers', async () => {
    const before = op ? await rowCount(c1) : null;
    const fwd0 = base.stats.forwarded, dup0 = radio.stats.rejected.DUPLICATE ?? 0;
    air.script({ dir: 'ul', code: c1.code, action: 'drop', times: 2 });
    const a = await pingNow(c1); const b = await pingNow(c1);
    check(a.sent && b.sent && !a.delivered && !b.delivered, 'the scripted uplink drops were delivered');
    air.script({ dir: 'ul', code: c1.code, action: 'dup' });
    const c = await pingNow(c1); check(c.delivered, 'the third uplink did not arrive');
    await clock.advance(60_000);
    const d = await pingNow(c1); check(d.delivered, 'the collar did not recover');
    check(base.stats.forwarded - fwd0 === 2, `server saw ${base.stats.forwarded - fwd0} packets, expected 2`);
    check((radio.stats.rejected.DUPLICATE ?? 0) - dup0 === 1, 'the duplicated radio frame was not rejected as a replay');
    if (op) check((await rowCount(c1)) - before === 2, 'row count does not match the packets that were delivered');
    check(c1.minGapSec >= 60, `uplinks ${c1.minGapSec} s apart`);
    return `air: ${air.stats.ulLost} uplinks lost, ${air.stats.duplicated} duplicated; lost samples are gone (v1 has no telemetry confirmation), seq gap accepted`;
  });

  // 5 ------------------------------------------------------------------ duplicates
  await run('duplicates: the same packet three times counts once, also hours later', async () => {
    c0.at = opts.points.inside;
    await untilDue(c0);
    const r = await pingNow(c0); check(r.delivered, 'the uplink did not arrive');
    const before = op ? await rowCount(c0) : null;
    const entry = { ...base.lastEntry, receivedAt: clock.now() };
    for (let i = 0; i < 3; i++) { const x = await base.retransmit(entry); check(x.status === 200, `duplicate answered ${x.status}`); check(x.json.sound === false && x.json.vibrate === false, 'a duplicate delivered a signal'); }
    if (canServerTime) {
      await clock.advance(2 * 3600_000); await opts.serverTick();
      const x = await base.retransmit(entry, { backfill: true }); check(x.status === 200, `old duplicate answered ${x.status} ${x.json?.code ?? ''}`);
    }
    if (op) check((await rowCount(c0)) === before, 'a duplicate was stored');
    return canServerTime ? '3 copies + 1 copy two hours later: one row' : '3 copies: one row (the 2 h replay needs server clock control)';
  });

  // 6 ------------------------------------------------------------------ internet outage + backfill
  await run('internet outage: base queues, collars keep pinging, backfill after the return', async () => {
    const before = op ? [await rowCount(c0), await rowCount(c1)] : null;
    const seen0 = op ? (await device(c0)).lastSeenAt : null;
    base.internet = false;
    const q0 = base.stats.queued;
    c0.nextDueAt = c1.nextDueAt = clock.now();
    await world.run(5 * 60, { heartbeats: false });
    c0.at = opts.points.outside; await pingNow(c0); // an excursion while nobody can tell the server
    c0.at = opts.points.inside; await pingNow(c0);
    await world.run(14 * 60, { heartbeats: false });
    const queued = base.stats.queued - q0;
    check(queued >= 4, `only ${queued} packets queued`); check(collars.every((c) => c.minGapSec >= 60), 'uplinks under 60 s apart during the outage');
    base.internet = true;
    const hb = await base.heartbeat(); check(hb.status === 200, 'heartbeat after the outage');
    const sent = await base.flush();
    check(sent === queued && base.queue.length === 0, `flushed ${sent} of ${queued}`);
    check(base.stats.errors.length === 0, `backfill errors ${JSON.stringify(base.stats.errors[0])}`);
    if (op) {
      const after = [await rowCount(c0), await rowCount(c1)];
      check(after[0] + after[1] - before[0] - before[1] === queued, `rows +${after[0] + after[1] - before[0] - before[1]}, expected +${queued}`);
      check((await device(c0)).lastSeenAt === seen0 || new Date((await device(c0)).lastSeenAt) >= new Date(seen0), 'lastSeenAt moved back');
    }
    await base.heartbeat();
    check(base.lastHeartbeat.json.pending !== undefined, 'no heartbeat after the flush');
    metrics.backfilled = base.stats.backfilled;
    return `${queued} packets queued during ${19} min, ${sent} backfilled, queue empty`;
  });

  // 7 ------------------------------------------------------------------ command round trip
  await run('command: QUEUED -> SENT -> COMMAND frame -> collar applies -> CMD_ACK frame -> EXECUTED; test sound refused', async () => {
    const test = await op.call('POST', `/api/v1/devices/${dev(c0)}/test-signal`, { signal: 'SOUND' });
    check(test.status === 409 && test.json.code === 'LORA_TEST_NOT_SUPPORTED', `test-signal answered ${test.status} ${test.json?.code}`);
    const t0c = clock.now();
    const q = await op.call('POST', `/api/v1/devices/${dev(c0)}/commands`, { type: 'SET_POLL_SECONDS', seconds: 600 });
    check(q.status === 202 && q.json.state === 'QUEUED' && q.json.seq >= 1, `queue answered ${q.status} ${JSON.stringify(q.json)}`);
    const id = q.json.commandId;
    check((await cmdState(c0, id)).state === 'QUEUED', 'not QUEUED');
    await clock.advance(30_000); await world.heartbeat();
    check((await cmdState(c0, id)).state === 'SENT', 'heartbeat did not make it SENT');
    await untilDue(c0);
    const r1 = await pingNow(c0);
    check(r1.downlinkType === 0x20 && r1.rx === 'APPLIED', `the uplink was not answered by COMMAND (${r1.downlinkType} ${r1.rx})`);
    check(c0.link.lastCmdSeq === q.json.seq && c0.pollSec === 600, `pollSec ${c0.pollSec}`);
    check((await cmdState(c0, id)).state === 'SENT', 'EXECUTED before the collar reported it');
    // the collar's next opportunities carry CMD_ACK; both attempts are lost: it gives up (2 attempts per operation) and the base,
    // which never saw an ack, keeps offering the SAME command: the collar must re-ack the prior status without running it again
    air.script({ dir: 'ul', code: c0.code, type: 0x02, action: 'drop', times: 2 });
    const r2 = await pingNow(c0), r2b = await pingNow(c0);
    check(r2.kind === 'CMD_ACK' && r2b.kind === 'CMD_ACK' && !r2.delivered && !r2b.delivered, `CMD_ACK attempts: ${r2.kind}/${r2b.kind}`);
    check(!c0.link.pendCmdAck, 'the collar kept retrying a CMD_ACK beyond 2 attempts');
    const rec = () => Buffer.from(c0.store.m.get(4)).toString('hex');
    const state0 = rec();
    const r3 = await pingNow(c0);
    check(r3.downlinkType === 0x20 && r3.rx === 'APPLIED', `the base did not offer the unacknowledged command again (${r3.downlinkType} ${r3.rx})`);
    check(rec() === state0 && c0.link.pendCmdAck, 'the repeated command ran twice or was not re-acked');
    const r4 = await pingNow(c0); check(r4.kind === 'CMD_ACK' && r4.delivered, `next uplink was ${r4.kind}`);
    await clock.advance(30_000); await world.heartbeat();
    let done = await cmdState(c0, id);
    if (done.state !== 'EXECUTED') { await pingNow(c0); done = await cmdState(c0, id); } // legacy server: the outcome rides on the next telemetry
    check(done.state === 'EXECUTED' && done.ackedAt, `state ${done.state} after the CMD_ACK outcome`);
    const latency = Math.round((clock.now() - t0c) / 1000);
    await untilDue(c0); await pingNow(c0);
    check((await cmdState(c0, id)).ackedAt === done.ackedAt, 'a repeated ack changed the command');
    await untilDue(c0); await pingNow(c0);
    check(base.cache.get(c0.code).nextInterval === 600, `interval after SET_POLL is ${base.cache.get(c0.code).nextInterval}`);
    metrics.commandLatencySec = latency;
    return `executed ${latency} virtual s after the request, CMD_ACK delivered, poll now ${c0.pollSec} s`;
  }, { needs: ['operator'] });

  // 8 ------------------------------------------------------------------ fence change, config transfer, cfg ack
  await run('fence change: cfgChanged, 229-byte fragments over a lossy radio (PHY CRC drop, bad MIC), CONFIG_ACK = SYNCED', async () => {
    const gid = opts.operator.geofenceId ?? (await op.call('GET', '/api/v1/geofences')).json?.[0]?.id;
    check(gid, 'no geofence id');
    const g = await op.call('GET', `/api/v1/geofences/${gid}`); check(g.status === 200, `GET geofence ${g.status}`);
    const ring = g.json.polygon.coordinates[0];
    const cx = ring.reduce((s, p) => s + p[0], 0) / ring.length; const cy = ring.reduce((s, p) => s + p[1], 0) / ring.length;
    const rx = Math.max(...ring.map((p) => Math.abs(p[0] - cx))) * 1.3; const ry = Math.max(...ring.map((p) => Math.abs(p[1] - cy))) * 1.3;
    const pts = Array.from({ length: 48 }, (_, i) => [cx + rx * Math.cos((i / 48) * 2 * Math.PI), cy + ry * Math.sin((i / 48) * 2 * Math.PI)]);
    const grown = [...pts, pts[0]]; // a 48-vertex ellipse: the blob is 396 bytes = two fragments
    const oldVersion = c0.cfgVersion;
    const p = await op.call('PATCH', `/api/v1/geofences/${gid}`, { polygon: { type: 'Polygon', coordinates: [grown] } });
    check(p.status === 200, `PATCH geofence ${p.status} ${JSON.stringify(p.json)?.slice(0, 120)}`);
    await clock.advance(30_000);
    const hb = await base.heartbeat();
    const changed = hb.json.cfgChanged.find((x) => x.code === c0.code);
    check(changed && changed.cfgVersion > oldVersion, `cfgChanged has no newer version for ${c0.code}`);
    air.ulLoss = 0.15; air.dlLoss = 0.25;
    air.script({ dir: 'dl', code: c0.code, type: 0x11, action: 'phyCrc' }).script({ dir: 'dl', code: c0.code, type: 0x11, action: 'corrupt' });
    const dl0 = radio.stats.downlinks;
    await world.run(40 * 60);
    air.ulLoss = 0; air.dlLoss = 0;
    check(c0.cfgVersion === changed.cfgVersion, `collar runs ${c0.cfgVersion}, server ${changed.cfgVersion} (${JSON.stringify(c0.stats.rx)}, ${JSON.stringify(radio.events.slice(-3))})`);
    check(air.stats.crcErrors >= 1 && (c0.stats.rx.BAD_MIC ?? 0) >= 1, `no PHY CRC drop or MIC failure was exercised (${air.stats.crcErrors}, ${JSON.stringify(c0.stats.rx)})`);
    const frags = Math.ceil(base.cfg.get(c0.code).bytes.length / 229);
    await pingNow(c0); // a telemetry frame: the server learns the applied version
    check(base.cache.get(c0.code).reply.cfg.stale === false, 'the server still sees the collar as stale');
    const d = await device(c0);
    check(d.geofenceSync.state === 'SYNCED' && d.geofenceSync.appliedVersion === changed.cfgVersion, `geofenceSync ${JSON.stringify(d.geofenceSync)}`);
    metrics.configFragments = frags; metrics.configDownlinks = radio.stats.downlinks - dl0; metrics.configVersion = changed.cfgVersion;
    return `v${oldVersion} -> v${changed.cfgVersion}, ${frags} fragments, ${radio.stats.downlinks - dl0} downlinks, ${air.stats.crcErrors} PHY CRC drop(s), ${c0.stats.rx.BAD_MIC} bad MIC, SYNCED`;
  }, { needs: ['operator'] });

  // 9 ------------------------------------------------------------------ base offline
  await run('base offline: one GATEWAY_OFFLINE, no DEVICE_OFFLINE; restored; a dead collar still gets DEVICE_OFFLINE', async () => {
    const animal1 = (await device(c1)).animalId;
    const animal0 = (await device(c0)).animalId;
    const restoredBefore = (await allAlerts('GATEWAY_RESTORED')).length; // the 2 h jump of the duplicates step already caused one outage
    // Both collars are heard just before the base goes down: an earlier step leaves one of them silent for longer than the server's
    // cap on how much of a base outage is forgiven (GATEWAY_SUPPRESS_MAX_SEC, 2 h), and that one would rightly be reported at once.
    await world.run(6 * 60);
    base.silent = true; // power or router gone: no heartbeat, nothing is received or forwarded
    await clock.advance(120_000); await opts.serverTick();
    await clock.advance(30_000); await opts.serverTick();
    const off = await alertsOf('GATEWAY_OFFLINE');
    check(off.length === 1 && off[0].severity === 'CRITICAL', `GATEWAY_OFFLINE x${off.length}`);
    await clock.advance(25 * 60_000); await opts.serverTick(); // far past the collar threshold, base still down
    check((await alertsOf('GATEWAY_OFFLINE')).length === 1, 'GATEWAY_OFFLINE duplicated');
    check((await alertsOf('DEVICE_OFFLINE')).length === 0, 'DEVICE_OFFLINE raised for collars behind a dead base');
    base.silent = false;
    const hb = await base.heartbeat(); check(hb.status === 200, 'heartbeat after the outage');
    check((await alertsOf('GATEWAY_OFFLINE')).length === 0, 'GATEWAY_OFFLINE still active');
    const restored = await allAlerts('GATEWAY_RESTORED');
    check(restored.length - restoredBefore === 1, `GATEWAY_RESTORED +${restored.length - restoredBefore}, expected exactly one`);
    c1.dead = true; // this collar never comes back
    c0.nextDueAt = clock.now();
    await world.run(16 * 60); await opts.serverTick();
    const offline = await alertsOf('DEVICE_OFFLINE');
    check(offline.some((a) => a.animalId === animal1), 'the dead collar never got DEVICE_OFFLINE');
    check(!offline.some((a) => a.animalId === animal0), 'the living collar got DEVICE_OFFLINE');
    check((await alertsOf('GATEWAY_OFFLINE')).length === 0, 'GATEWAY_OFFLINE came back');
    return 'GATEWAY_OFFLINE once, none for the collars; after the return the dead collar is reported';
  }, { needs: ['operator', 'serverTime', 'twoCollars'] });

  // 10 ----------------------------------------------------------------- a rejected command is reported, never EXECUTED
  const needFields = () => { if (base.unsupported) throw new Skip(`server does not know the radio outcome fields yet (HTTP ${base.unsupported.status} on ${base.unsupported.where}: ${base.unsupported.message})`); };
  await run('rejected command: CMD_ACK status 3 (untrusted time) reaches the server over HTTP, never EXECUTED', async () => {
    c0.dead = false; c0.nextDueAt = clock.now();
    const q = await op.call('POST', `/api/v1/devices/${dev(c0)}/commands`, { type: 'SET_POLL_SECONDS', seconds: 120 });
    check(q.status === 202, `queue answered ${q.status}`);
    const poll0 = c0.pollSec;
    c0.timeValid = false; // no valid UTC: the collar cannot prove the command is fresh and must reject it
    await clock.advance(30_000); await world.heartbeat();
    await untilDue(c0); const r1 = await pingNow(c0);
    check(r1.downlinkType === 0x20, `uplink ${r1.kind} was not answered by COMMAND`);
    check(c0.pollSec === poll0, 'the collar applied a command it could not verify');
    const r2 = await pingNow(c0); check(r2.kind === 'CMD_ACK', `next uplink was ${r2.kind}`);
    c0.timeValid = true;
    const outKey = `c:${c0.code}:${q.json.seq}:3`; // the base's own record of THIS command's CMD_ACK(status 3)
    check(base.outcomes.some((o) => o.key === outKey && o.ackCmd === q.json.seq && o.ackCmdStatus === 3) || base.deliveredOutcomes.has(outKey), `the base recorded no CMD_ACK(status 3) for command seq ${q.json.seq}`);
    await clock.advance(30_000); await world.heartbeat();
    needFields();
    check(!base.outcomes.some((o) => o.ackCmd === q.json.seq), 'the rejection is still waiting at the base: HTTP did not accept it');
    const st = await cmdState(c0, q.json.commandId);
    check(st.commandId === q.json.commandId, `the server answered for command ${st.commandId}, expected ${q.json.commandId}`);
    check(st.state === 'REJECTED', `command ${q.json.commandId} is ${st.state}, expected REJECTED`);
    check(st.rejectReason === 'EXPIRED', `command ${q.json.commandId} rejectReason ${st.rejectReason}, expected EXPIRED (CMD_ACK status 3)`);
    check(!st.ackedAt || st.state === 'REJECTED', 'a rejected command carries an executed timestamp');
    return `command ${q.json.commandId}: REJECTED, reason EXPIRED (status 3 delivered), collar poll still ${c0.pollSec} s`;
  }, { needs: ['operator'] });

  // 11 ----------------------------------------------------------------- a rejected config is reported, old config kept
  await run('rejected config: a corrupted fragment fails the blob CRC, CONFIG_ACK status 1 reaches HTTP, the old fence stays', async () => {
    const gid = opts.operator.geofenceId ?? (await op.call('GET', '/api/v1/geofences')).json?.[0]?.id;
    const g = await op.call('GET', `/api/v1/geofences/${gid}`); check(g.status === 200, `GET geofence ${g.status}`);
    const ring = g.json.polygon.coordinates[0].slice(0, -1);
    const shrunk = ring.map(([x, y], i) => [x + (i % 2 ? 1e-5 : -1e-5), y]); // a small real change: a new version
    const p = await op.call('PATCH', `/api/v1/geofences/${gid}`, { polygon: { type: 'Polygon', coordinates: [[...shrunk, shrunk[0]]] } });
    check(p.status === 200, `PATCH geofence ${p.status}`);
    const v0 = c0.cfgVersion, acks0 = c0.stats.kinds.CONFIG_ACK ?? 0;
    await clock.advance(30_000); await world.heartbeat();
    radio.faults.flipFragmentBit = 1; // RAM corruption on the base: the encrypted frame is authentic, the blob is not
    // run until the base saw the refusal (a CRC / LENGTH refusal is retried after the cooldown: this step looks at the refusal itself)
    for (let i = 0; i < 20 && !radio.byCode(c0.code).transfer?.rejected; i++) await world.run(60);
    check((c0.stats.kinds.CONFIG_ACK ?? 0) > acks0 && c0.cfgVersion === v0, `collar runs v${c0.cfgVersion} (was v${v0}), uplinks ${JSON.stringify(c0.stats.kinds)}`);
    const t = radio.byCode(c0.code).transfer;
    check(t?.rejected && t.rejectStatus === 1, `base transfer ${JSON.stringify({ rejected: t?.rejected, status: t?.rejectStatus })}`);
    needFields();
    await world.run(90); // heartbeats carry the refusal to the server
    check(!base.outcomes.some((o) => o.kind === 'cfg'), 'the config rejection is still waiting at the base');
    const d = await device(c0);
    check(d.geofenceSync.rejection, `no persisted config rejection (geofenceSync ${JSON.stringify(d.geofenceSync)})`);
    check(d.geofenceSync.rejection.version === t.version, `rejection names version ${d.geofenceSync.rejection.version}, the refused transfer was v${t.version}`);
    check(d.geofenceSync.rejection.reason === 'CRC', `rejection reason ${d.geofenceSync.rejection.reason}, expected CRC (CONFIG_ACK status 1)`);
    check(d.geofenceSync.state !== 'SYNCED' && d.geofenceSync.appliedVersion === v0, `geofenceSync ${JSON.stringify(d.geofenceSync)} shows the refused version as applied`);
    return `CONFIG_ACK(status 1) for v${t.version} delivered, persisted as rejection CRC, collar keeps v${c0.cfgVersion}`;
  }, { needs: ['operator'] });

  const failed = steps.filter((s) => s.status === 'FAIL').length;
  metrics.virtualMinutes = Math.round((clock.now() - t0) / 60_000);
  metrics.radio = air.stats;
  metrics.base = { forwarded: base.stats.forwarded, backfilled: base.stats.backfilled, retransmits: base.stats.retransmits, heartbeats: base.stats.heartbeats, errors: base.stats.errors.length, firstError: base.stats.errors[0] ?? null, outcomesDelivered: base.stats.outcomesDelivered, outcomesPending: base.outcomes.length, downlinks: radio.stats.downlinks, rejectedFrames: radio.stats.rejected };
  metrics.collars = collars.map((c) => ({ code: c.code, pings: c.stats.uplinks, kinds: c.stats.kinds, minIntervalSec: c.minGapSec === Infinity ? null : c.minGapSec, bootId: c.bootId, seq: c.seq }));
  const traceHash = createHash('sha256').update(trace.join('\n')).digest('hex').slice(0, 16);
  return { ok: failed === 0, failed, steps, metrics, trace, traceHash, serverFieldsUnsupported: base.unsupported };
}

export function formatReport({ steps, metrics, failed, serverFieldsUnsupported, traceHash }) {
  const lines = steps.map((s, i) => `${s.status.padEnd(4)}  ${i + 1}. ${s.name}${s.detail ? `\n        ${s.detail}` : ''}`);
  const count = (k) => steps.filter((s) => s.status === k).length;
  if (serverFieldsUnsupported) lines.push('', `SERVER_FIELDS_UNSUPPORTED: the server answered ${serverFieldsUnsupported.status} on ${serverFieldsUnsupported.where} because it does not know ackCmdStatus / ackCfg / acks yet (${serverFieldsUnsupported.message}); applied commands were reported the legacy way, rejections stay queued at the base`);
  lines.push('', `metrics: ${JSON.stringify(metrics)}`, `trace: ${traceHash ?? 'n/a'}`, `result: ${count('PASS')} PASS, ${failed} FAIL, ${count('SKIP')} SKIP`);
  return lines.join('\n');
}

async function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      url: { type: 'string' }, codes: { type: 'string' }, 'gateway-key': { type: 'string' }, inside: { type: 'string' }, outside: { type: 'string' },
      token: { type: 'string' }, farm: { type: 'string' }, geofence: { type: 'string' }, seed: { type: 'string' }, 'allow-remote': { type: 'boolean' },
    },
  });
  const key = values['gateway-key'] ?? process.env.QAMQOR_GATEWAY_KEY;
  const pt = (s) => { const [lat, lng] = String(s).split(',').map(Number); if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new Error('Points are "lat,lng"'); return { lat, lng }; };
  if (!values.url || !values.codes || !values.inside || !values.outside) throw new Error('Usage: node hardware-emulator.mjs --url <url> --codes <c1,c2> --inside lat,lng --outside lat,lng [--token JWT --farm ID [--geofence ID]] [--seed N]');
  const codes = values.codes.split(',').map((s) => s.trim());
  for (const c of codes) if (!/^[0-9]{8}$/.test(c)) throw new Error(`Bad device code ${c}`);
  if (values['allow-remote']) console.error('WARNING: --allow-remote given, the emulator will talk to a non-local server');
  const result = await runScenario({
    baseUrl: values.url, allowRemote: values['allow-remote'] === true, gatewayKey: key, codes, seed: Number(values.seed ?? 1),
    points: { inside: pt(values.inside), outside: pt(values.outside) },
    operator: values.token && values.farm ? { token: values.token, farmId: values.farm, geofenceId: values.geofence } : null,
    throttleHeartbeats: true,
  });
  console.log(formatReport(result));
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exitCode = 1; });
}
