// Hardware v1 emulator: N LoRa collars and ONE base against a server URL (docs/architecture/hardware-v1-system.md 1.3-1.7,
// lora-protocol.md). Node 22, no dependencies. Time is virtual: nothing here sleeps for the length of an interval; the
// scenario advances a clock and the packets carry `ageSec`, like a real base does. A caller that controls the server's
// clock too (the Jest spec does) passes `advanceServer` / `serverTick`; against a plain server the steps that need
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

export const FRAGMENT_BYTES = 52; // docs/architecture/hardware-v1-system.md 1.7: config fragments of ~52 B
const LOCAL_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

export function assertLocalUrl(url, allowRemote = false) {
  const u = new URL(url);
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Only http(s) URLs are supported');
  if (!LOCAL_HOSTS.has(u.hostname) && !allowRemote) {
    throw new Error(`Refusing non-local host ${u.hostname}: this tool emulates hardware and must not be pointed at a real server (pass --allow-remote to override)`);
  }
  return u.origin;
}

// ---------------------------------------------------------------- small utilities
let CRC_TABLE;
export function crc32(buf) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function prng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Failure extends Error {}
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

/** The radio: seeded random loss in both directions plus scripted drops / corruption. */
export class Radio {
  constructor(seed = 1, { ulLoss = 0, dlLoss = 0 } = {}) {
    this.rnd = prng(seed); this.ulLoss = ulLoss; this.dlLoss = dlLoss;
    this.dropUl = 0; this.dropDl = 0; this.corruptDl = 0;
    this.stats = { ulSent: 0, ulLost: 0, dlSent: 0, dlLost: 0, corrupted: 0 };
  }
  ul() { this.stats.ulSent++; if (this.dropUl > 0 || this.rnd() < this.ulLoss) { if (this.dropUl > 0) this.dropUl--; this.stats.ulLost++; return false; } return true; }
  dl() { this.stats.dlSent++; if (this.dropDl > 0 || this.rnd() < this.dlLoss) { if (this.dropDl > 0) this.dropDl--; this.stats.dlLost++; return false; } return true; }
  /** One config fragment on the downlink: null = lost, otherwise the bytes (one flipped bit while `corruptDl` is set). */
  fragment(bytes) {
    if (!this.dl()) return null;
    if (this.corruptDl > 0) { this.corruptDl--; this.stats.corrupted++; const b = Buffer.from(bytes); b[0] ^= 0x01; return b; }
    return bytes;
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

// ---------------------------------------------------------------- the base (gateway)
export class Base {
  constructor({ baseUrl, key, fetchImpl, clock, onRateLimited }) {
    this.baseUrl = baseUrl; this.key = key; this.f = fetchImpl; this.clock = clock;
    this.onRateLimited = onRateLimited;
    this.internet = true; this.silent = false;
    this.queue = []; this.cache = new Map(); this.cfg = new Map(); this.heard = new Map();
    this.bootAt = clock.now(); this.lastHeartbeat = null;
    this.stats = { forwarded: 0, backfilled: 0, queued: 0, dropped: 0, errors: [], heartbeats: 0, retransmits: 0, retryLater: 0 };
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

  /** What the base answers a collar with (its ACK cache: the answer to the PREVIOUS ping, see 1.3). */
  ackFor(code, pkt) {
    const c = this.cache.get(code) ?? {};
    const cmd = c.command && !(c.command.expiresAt && Date.parse(c.command.expiresAt) < this.clock.now() - 0) ? c.command : null;
    const serverCfg = c.cfgVersion ?? null;
    return { nextInterval: c.nextInterval ?? 300, cmd, cfgStale: serverCfg !== null && serverCfg !== (pkt.cfgVersion ?? 0), cfgClear: c.clear === true, cfgVersion: serverCfg, fromSeq: c.seq ?? null };
  }

  /** An uplink packet arrived over the radio. Returns the ACK the collar gets in its receive window. */
  async receiveUl(pkt, rssi, snr) {
    if (this.silent) return null; // the base is down
    const receivedAt = this.clock.now();
    this.heard.set(pkt.code, { code: pkt.code, rssi, snr, at: receivedAt });
    const c = this.cache.get(pkt.code);
    if (c?.command && pkt.ackCmd === c.command.seq) delete c.command; // the collar reported it: stop offering it
    const ack = this.ackFor(pkt.code, pkt); // what was cached BEFORE this packet; the 4G answer comes after the window closes
    const entry = { pkt: { ...pkt, rssi, snr }, receivedAt };
    // A 503 (PACKET_IN_PROGRESS: the server is still processing a copy of this very packet, Retry-After says when to ask again) or a
    // failed request is NOT the end of the packet: it stays in the queue and goes out with the next flush (oldest first, marked
    // backfill), exactly as during an internet outage. Any other answer settles it (200 = done; 4xx = the server will never take it).
    if (this.internet) {
      const r = await this.forward(entry);
      if (r.status !== 503 && r.status !== 0) return ack;
      this.stats.retryLater++;
      this.pendingRetry = true; // the next heartbeat (the base's own timer) sends the queue again
      if (r.retryAfterSec) this.retryAfterSec = r.retryAfterSec;
    }
    if (this.queue.length >= 200) { this.queue.shift(); this.stats.dropped++; this.queue.push(entry); }
    else { this.queue.push(entry); this.stats.queued++; }
    return ack;
  }

  body(entry, backfill) {
    const { pkt } = entry;
    return {
      code: pkt.code, transport: 'LORA', rssi: pkt.rssi, snr: pkt.snr, seq: pkt.seq, bootId: pkt.bootId,
      latitude: pkt.latitude, longitude: pkt.longitude, accuracy: pkt.accuracy, cfgVersion: pkt.cfgVersion,
      ...(pkt.ackCmd != null && { ackCmd: pkt.ackCmd }),
      ...(pkt.autonomous && { autonomous: true }), ...(pkt.events?.length && { events: pkt.events }),
      ageSec: Math.max(0, Math.round((this.clock.now() - entry.receivedAt) / 1000)),
      ...(backfill && { backfill: true }),
    };
  }

  async forward(entry, { backfill = false } = {}) {
    const r = await this.http('POST', '/api/v1/device/telemetry', this.body(entry, backfill));
    if (r.status !== 200) { if (r.status !== 503) this.stats.errors.push({ status: r.status, code: r.json?.code ?? null, seq: entry.pkt.seq }); return r; }
    if (backfill) this.stats.backfilled++; else this.stats.forwarded++;
    if (!backfill) {
      const prev = this.cache.get(entry.pkt.code) ?? {};
      this.cache.set(entry.pkt.code, { ...prev, nextInterval: r.json.nextInterval, command: r.json.command ?? undefined, cfgVersion: r.json.cfg?.version ?? prev.cfgVersion, clear: r.json.cfg ? r.json.cfg.cleared === true : prev.clear, seq: entry.pkt.seq, reply: r.json });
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
    const r = await this.http('POST', '/api/v1/gateway/heartbeat', {
      firmwareVersion: 'emu-1.0', backhaul: 'ETHERNET', uptimeSec: Math.round((now - this.bootAt) / 1000),
      queueDepth: this.queue.length, clockSkewMs: 0, heard, unknownHeard: [],
    });
    this.lastHeartbeat = { at: now, status: r.status, json: r.json };
    if (r.status !== 200) return r;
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
      this.cache.set(ch.code, { ...c, cfgVersion: ch.cfgVersion, clear: ch.clear === true }); // clear: the fence was removed (radio CONFIG_CLEAR 0x15)
    }
    return r;
  }

  /** GET /device/geofence with If-None-Match; keeps the blob the base will cut into fragments. */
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

// ---------------------------------------------------------------- the collar
export class Collar {
  constructor({ code, radio, base, clock, rnd }) {
    this.code = code; this.radio = radio; this.base = base; this.clock = clock; this.rnd = rnd;
    this.bootId = 1; this.seq = 0; this.dead = false;
    this.pollSec = 300; this.nextIntervalSec = 300; this.nextDueAt = clock.now();
    this.lastCmdSeq = 0; this.pendingAck = null; this.cfgVersion = 0; this.cfgBytes = null;
    this.executions = 0; this.reAcks = 0; this.crcRejects = 0; this.cfgRounds = 0; this.cfgFragmentsSent = 0; this.cfgMs = null;
    this.missed = 0; this.minIntervalSeen = Infinity; this.acks = [];
    this.stats = { pings: 0, delivered: 0, acked: 0 };
  }

  packet(pos) {
    if (this.seq >= 0xffff) { this.bootId++; this.seq = 0; } // no wrap inside a boot: a new bootId (4.1)
    this.seq++;
    return { code: this.code, seq: this.seq, bootId: this.bootId, latitude: pos.lat, longitude: pos.lng, accuracy: 5, cfgVersion: this.cfgVersion, ...(this.pendingAck !== null && { ackCmd: this.pendingAck }) };
  }

  /** One scheduled ping + receive window. */
  async ping(pos, extra = {}) {
    if (this.dead) return { sent: false };
    const pkt = { ...this.packet(pos), ...extra };
    this.stats.pings++;
    this.last = pkt;
    const rssi = Math.round(-95 + this.rnd() * 20); const snr = Math.round((this.rnd() * 12 - 4) * 10) / 10;
    if (!this.radio.ul()) { this.onNoAck(); return { sent: true, delivered: false, pkt }; }
    this.stats.delivered++;
    const ack = await this.base.receiveUl(pkt, rssi, snr);
    if (ack === null || !this.radio.dl()) { this.onNoAck(); return { sent: true, delivered: true, acked: false, pkt }; }
    this.stats.acked++; this.missed = 0;
    this.acks.push({ seq: pkt.seq, fromSeq: ack.fromSeq, nextInterval: ack.nextInterval });
    this.nextIntervalSec = Math.max(1, ack.nextInterval);
    this.minIntervalSeen = Math.min(this.minIntervalSeen, ack.nextInterval);
    let executed = null;
    if (ack.cmd) {
      if (ack.cmd.seq > this.lastCmdSeq) { // idempotent: only a higher cmdSeq runs
        if (ack.cmd.type === 'SET_POLL_SECONDS' && ack.cmd.argument >= 60) this.pollSec = ack.cmd.argument;
        this.lastCmdSeq = ack.cmd.seq; this.executions++; executed = ack.cmd.seq;
      } else this.reAcks++;
      this.pendingAck = ack.cmd.seq <= this.lastCmdSeq ? this.lastCmdSeq : this.pendingAck;
    } else this.pendingAck = null; // the base moved on: the ack has arrived
    this.nextDueAt = this.clock.now() + this.nextIntervalSec * 1000;
    let synced = false;
    if (ack.cfgStale) {
      if (ack.cfgClear) synced = this.clearConfig(ack.cfgVersion); // base -> collar CONFIG_CLEAR: drop the fence, ack that version
      else synced = await this.syncConfig();
    }
    return { sent: true, delivered: true, acked: true, pkt, ack, executed, synced };
  }

  onNoAck() { this.missed++; this.nextDueAt = this.clock.now() + 60_000 * Math.min(this.missed, 5); } // retry later, never faster than 60 s

  /** CONFIG_CLEAR (configVersion): like an install, only a strictly higher version counts; the next packet reports it as the ack. */
  clearConfig(version) {
    if (!(version > this.cfgVersion)) return false;
    this.cfgBytes = null;
    this.cfgVersion = version;
    this.clears = (this.clears ?? 0) + 1;
    return true;
  }

  /** CFG_REQ rounds (1.7): ask for the missing fragments, collect them, verify size + CRC32, switch atomically. */
  async syncConfig(maxRounds = 12) {
    const cfg = await this.base.fetchConfig(this.code);
    if (!cfg) return false;
    const total = Math.ceil(cfg.bytes.length / FRAGMENT_BYTES);
    const got = new Map();
    const t0 = this.clock.now();
    for (let round = 0; round < maxRounds && got.size < total; round++) {
      this.cfgRounds++;
      if (!this.radio.ul()) continue; // CFG_REQ lost
      for (let i = 0; i < total; i++) {
        if (got.has(i)) continue;
        this.cfgFragmentsSent++;
        const frag = this.radio.fragment(cfg.bytes.subarray(i * FRAGMENT_BYTES, (i + 1) * FRAGMENT_BYTES));
        if (frag) got.set(i, frag);
      }
      await this.clock.advance(2_000); // one series of fragments + the collar's listening window
    }
    if (got.size < total) return false; // try again at the next ack
    const blob = Buffer.concat([...Array(total).keys()].map((i) => got.get(i)));
    if (blob.length !== cfg.size || crc32(blob) !== cfg.crc) { this.crcRejects++; return this.syncConfig(maxRounds); } // keep the old config, ask again
    this.cfgBytes = blob;
    this.cfgVersion = blob.readUInt32LE(0);
    this.cfgMs = this.clock.now() - t0;
    return true;
  }
}

// ---------------------------------------------------------------- the world (scheduler)
class World {
  constructor(opts) {
    this.clock = opts.clock; this.base = opts.base; this.collars = opts.collars; this.pos = opts.pos;
    this.throttle = opts.throttleHeartbeats; this.hbRealTimes = [];
  }
  where(c) { return c.at ?? this.pos.inside; }
  async heartbeat() {
    if (this.throttle) { // the server allows 6 per real minute per key; a fast virtual run must not trip it
      const t = performance.now(); this.hbRealTimes = this.hbRealTimes.filter((x) => t - x < 60_000);
      if (this.hbRealTimes.length >= 5) return null;
      this.hbRealTimes.push(t);
    }
    return this.base.heartbeat();
  }
  /** Runs virtual time in 30 s slices: heartbeat on the base's cadence, every collar when its timer is due. */
  async run(sec, { heartbeats = true } = {}) {
    const end = this.clock.now() + sec * 1000;
    const results = [];
    while (this.clock.now() < end) {
      await this.clock.advance(Math.min(30_000, end - this.clock.now()));
      if (heartbeats && this.base.internet && !this.base.silent) await this.heartbeat();
      for (const c of this.collars) if (!c.dead && c.nextDueAt <= this.clock.now()) results.push({ collar: c, r: await c.ping(this.where(c)) });
    }
    return results;
  }
  /** One ping of one collar now (the scenario decides when). */
  async pingNow(c, pos = this.where(c), extra) { return c.ping(pos, extra); }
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
  const rnd = prng(opts.seed ?? 1);
  const radio = new Radio((opts.seed ?? 1) + 1, { ulLoss: 0, dlLoss: 0 });
  const base = new Base({ baseUrl, key: opts.gatewayKey, fetchImpl, clock, onRateLimited: opts.onRateLimited ?? (async (s) => { await new Promise((r) => setTimeout(r, s * 1000)); }) });
  const collars = opts.codes.map((code) => new Collar({ code, radio, base, clock, rnd }));
  const world = new World({ clock, base, collars, pos: opts.points, throttleHeartbeats: opts.throttleHeartbeats === true });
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
    catch (e) { steps.push({ name, status: 'FAIL', detail: e instanceof Failure ? e.message : `${e.name}: ${e.message}` }); }
  };
  const listAlerts = async (qs) => { const r = await op.call('GET', `/api/v1/alerts?${qs}`); check(r.status === 200, `GET /alerts ${r.status}`); return Array.isArray(r.json) ? r.json : r.json.items; };
  const alertsOf = async (type) => (await listAlerts(`status=ACTIVE&type=${type}`)).filter((a) => a.type === type && a.status === 'ACTIVE');
  const allAlerts = async (type) => (await listAlerts(`type=${type}`)).filter((a) => a.type === type);
  const rowCount = async (c) => { const r = await op.call('GET', `/api/v1/device/telemetry?code=${c.code}&limit=50`); check(r.status === 200, `GET /device/telemetry ${r.status}`); return r.json.totalRecentPackets; };
  const device = async (c) => { const r = await op.call('GET', `/api/v1/devices/${dev(c)}`); check(r.status === 200, `GET /devices ${r.status}`); return r.json; };
  const cmdState = async (c, id) => { const r = await op.call('GET', `/api/v1/devices/${dev(c)}/commands/${id}`); check(r.status === 200, `GET command ${r.status}`); return r.json; };
  const zoneOf = (c) => base.cache.get(c.code)?.reply?.zone;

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

  // 2 ------------------------------------------------------------------ regular pings (+ initial config transfer)
  await run('regular pings: ACK carries the previous answer, interval >= 60 s, config installed', async () => {
    const results = await world.run(11 * 60);
    for (const c of collars) {
      check(c.stats.acked >= 3, `${c.code}: only ${c.stats.acked} acked pings`);
      check(c.acks.every((a) => a.fromSeq === null || a.fromSeq < a.seq), `${c.code}: an ACK carried the answer to the very same ping`);
      check(c.nextIntervalSec === 300, `${c.code}: interval ${c.nextIntervalSec} s, expected 300`);
      check(c.cfgVersion > 0, `${c.code}: no config installed`);
    }
    check(base.stats.errors.length === 0, `base got errors: ${JSON.stringify(base.stats.errors[0])}`);
    check(collars.every((c) => zoneOf(c) === 'GREEN'), `zone ${collars.map(zoneOf)} expected GREEN`);
    return `${results.length} pings, ${collars.map((c) => c.stats.acked).join('/')} acked, all intervals 300 s`;
  });

  // 3 ------------------------------------------------------------------ crossing the border
  await run('border crossing: RED, alert cadence 60 s, back to normal', async () => {
    await clock.advance(c0.nextIntervalSec * 1000);
    c0.at = opts.points.outside;
    await world.pingNow(c0); check(zoneOf(c0) === 'RED', `zone ${zoneOf(c0)} outside the border`);
    check(base.cache.get(c0.code).nextInterval === 60, `server answered interval ${base.cache.get(c0.code).nextInterval}, expected 60`);
    if (op) {
      const animal = (await device(c0)).animalId;
      check((await alertsOf('GEOFENCE_BREACH')).some((a) => a.animalId === animal), 'no GEOFENCE_BREACH alert');
    }
    await clock.advance(60_000); await world.pingNow(c0);
    check(c0.nextIntervalSec === 60, `collar runs at ${c0.nextIntervalSec} s while outside`);
    c0.at = opts.points.inside;
    await clock.advance(60_000); await world.pingNow(c0); check(zoneOf(c0) === 'GREEN', `zone ${zoneOf(c0)} after return`);
    await clock.advance(60_000); await world.pingNow(c0);
    check(c0.nextIntervalSec === 300, `collar back at ${c0.nextIntervalSec} s`);
    if (op) check((await alertsOf('GEOFENCE_BREACH')).length === 0, 'breach alert still ACTIVE after the return');
    return 'RED -> 60 s -> GREEN -> 300 s';
  });

  // 4 ------------------------------------------------------------------ packet loss
  await run('packet loss: lost uplinks and lost ACKs, no duplicates, collar recovers', async () => {
    const before = op ? await rowCount(c1) : null;
    const fwd0 = base.stats.forwarded;
    radio.dropUl = 2;
    const a = await world.pingNow(c1); const b = await world.pingNow(c1);
    check(!a.delivered && !b.delivered, 'the scripted uplink drops were delivered');
    check(c1.missed === 2, `missed ${c1.missed}`);
    check(c1.nextDueAt - clock.now() >= 60_000, 'retry sooner than 60 s');
    await clock.advance(120_000);
    radio.dropDl = 1;
    const c = await world.pingNow(c1); // reaches the server, its ACK is lost
    check(c.delivered && !c.acked, 'expected delivered without ACK');
    await clock.advance(60_000);
    const d = await world.pingNow(c1);
    check(d.acked && c1.missed === 0, 'collar did not recover');
    check(base.stats.forwarded - fwd0 === 2, `server saw ${base.stats.forwarded - fwd0} packets, expected 2`);
    if (op) check((await rowCount(c1)) - before === 2, 'row count does not match the packets that were delivered');
    check(c1.minIntervalSeen >= 60, `an interval of ${c1.minIntervalSeen} s was issued`);
    return `radio: ${radio.stats.ulLost} uplink + ${radio.stats.dlLost} downlink lost, seq gap accepted`;
  });

  // 5 ------------------------------------------------------------------ duplicates
  await run('duplicates: the same packet three times counts once, also hours later', async () => {
    c0.at = opts.points.inside;
    await clock.advance(c0.nextIntervalSec * 1000);
    const r = await world.pingNow(c0); check(r.acked, 'no ACK');
    const before = op ? await rowCount(c0) : null;
    const entry = { pkt: { ...r.pkt, rssi: -90, snr: 2 }, receivedAt: clock.now() };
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
    c0.at = opts.points.outside; await clock.advance(60_000); await world.pingNow(c0); // an excursion while nobody can tell the server
    c0.at = opts.points.inside; await clock.advance(60_000); await world.pingNow(c0);
    await world.run(14 * 60, { heartbeats: false });
    const queued = base.stats.queued - q0;
    check(queued >= 4, `only ${queued} packets queued`); check(collars.every((c) => c.minIntervalSeen >= 60), 'interval under 60 s during the outage');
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
  await run('command: QUEUED -> SENT -> executed by the collar -> EXECUTED only by ackCmd; test sound refused', async () => {
    const test = await op.call('POST', `/api/v1/devices/${dev(c0)}/test-signal`, { signal: 'SOUND' });
    check(test.status === 409 && test.json.code === 'LORA_TEST_NOT_SUPPORTED', `test-signal answered ${test.status} ${test.json?.code}`);
    const t0c = clock.now();
    const q = await op.call('POST', `/api/v1/devices/${dev(c0)}/commands`, { type: 'SET_POLL_SECONDS', seconds: 600 });
    check(q.status === 202 && q.json.state === 'QUEUED' && q.json.seq >= 1, `queue answered ${q.status} ${JSON.stringify(q.json)}`);
    const id = q.json.commandId;
    check((await cmdState(c0, id)).state === 'QUEUED', 'not QUEUED');
    await clock.advance(30_000); await base.heartbeat();
    check((await cmdState(c0, id)).state === 'SENT', 'heartbeat did not make it SENT');
    await clock.advance(c0.nextDueAt > clock.now() ? c0.nextDueAt - clock.now() : 1000);
    const r1 = await world.pingNow(c0);
    check(r1.executed === q.json.seq, `collar did not execute (got ${r1.executed})`);
    check(c0.pollSec === 600, `pollSec ${c0.pollSec}`);
    check((await cmdState(c0, id)).state === 'SENT', 'EXECUTED before the collar reported it');
    await clock.advance(c0.nextIntervalSec * 1000);
    await world.pingNow(c0); // carries ackCmd
    const done = await cmdState(c0, id);
    check(done.state === 'EXECUTED' && done.ackedAt, `state ${done.state} after ackCmd`);
    const latency = Math.round((clock.now() - t0c) / 1000);
    // a stale ACK cache offers the command again: the collar acks but does not run it twice
    const exec = c0.executions;
    base.cache.set(c0.code, { ...(base.cache.get(c0.code) ?? {}), command: { id, type: 'SET_POLL_SECONDS', seq: q.json.seq, argument: 600 } });
    await clock.advance(c0.nextIntervalSec * 1000); await world.pingNow(c0);
    check(c0.executions === exec && c0.reAcks >= 1, 'the command ran twice');
    await clock.advance(c0.nextIntervalSec * 1000); await world.pingNow(c0);
    check((await cmdState(c0, id)).ackedAt === done.ackedAt, 'a repeated ack changed the command');
    check(base.cache.get(c0.code).nextInterval === 600, `interval after SET_POLL is ${base.cache.get(c0.code).nextInterval}`);
    metrics.commandLatencySec = latency;
    return `executed ${latency} virtual s after the request, interval now ${c0.nextIntervalSec} s`;
  }, { needs: ['operator'] });

  // 8 ------------------------------------------------------------------ fence change, config transfer, cfg ack
  await run('fence change: cfgChanged, fragments over a lossy radio, CRC rejects a corrupt copy, cfg ack = SYNCED', async () => {
    const gid = opts.operator.geofenceId ?? (await op.call('GET', '/api/v1/geofences')).json?.[0]?.id;
    check(gid, 'no geofence id');
    const g = await op.call('GET', `/api/v1/geofences/${gid}`); check(g.status === 200, `GET geofence ${g.status}`);
    const ring = g.json.polygon.coordinates[0];
    const cx = ring.reduce((s, p) => s + p[0], 0) / ring.length; const cy = ring.reduce((s, p) => s + p[1], 0) / ring.length;
    const rx = Math.max(...ring.map((p) => Math.abs(p[0] - cx))) * 1.3; const ry = Math.max(...ring.map((p) => Math.abs(p[1] - cy))) * 1.3;
    const pts = Array.from({ length: 48 }, (_, i) => [cx + rx * Math.cos((i / 48) * 2 * Math.PI), cy + ry * Math.sin((i / 48) * 2 * Math.PI)]);
    const grown = [...pts, pts[0]]; // a 48-vertex ellipse: the blob spans several 52-byte fragments
    const oldVersion = c0.cfgVersion;
    const p = await op.call('PATCH', `/api/v1/geofences/${gid}`, { polygon: { type: 'Polygon', coordinates: [grown] } });
    check(p.status === 200, `PATCH geofence ${p.status} ${JSON.stringify(p.json)?.slice(0, 120)}`);
    await clock.advance(30_000);
    const hb = await base.heartbeat();
    const changed = hb.json.cfgChanged.find((x) => x.code === c0.code);
    check(changed && changed.cfgVersion > oldVersion, `cfgChanged has no newer version for ${c0.code}`);
    radio.dlLoss = 0.3; radio.corruptDl = 1; // a lossy link and one flipped bit
    await clock.advance(Math.max(1000, c0.nextDueAt - clock.now()));
    const r = await world.pingNow(c0);
    radio.dlLoss = 0;
    check(r.acked && r.ack.cfgStale, 'the ACK did not say cfgStale');
    check(c0.cfgVersion === changed.cfgVersion, `collar runs ${c0.cfgVersion}, server ${changed.cfgVersion}`);
    check(c0.crcRejects >= 1, 'the corrupted fragment was not rejected by CRC');
    const frags = Math.ceil(base.cfg.get(c0.code).bytes.length / FRAGMENT_BYTES);
    await clock.advance(c0.nextIntervalSec * 1000);
    const after = await world.pingNow(c0);
    check(base.cache.get(c0.code).reply.cfg.stale === false, 'the server still sees the collar as stale');
    const d = await device(c0);
    check(d.geofenceSync.state === 'SYNCED' && d.geofenceSync.appliedVersion === changed.cfgVersion, `geofenceSync ${JSON.stringify(d.geofenceSync)}`);
    metrics.configFragments = frags; metrics.configFragmentTransmissions = c0.cfgFragmentsSent; metrics.configRounds = c0.cfgRounds;
    return `v${oldVersion} -> v${changed.cfgVersion}, ${frags} fragments (${c0.cfgFragmentsSent} sent), ${c0.cfgRounds} rounds, ${c0.crcRejects} CRC reject(s), SYNCED${after.acked ? '' : ''}`;
  }, { needs: ['operator'] });

  // 9 ------------------------------------------------------------------ base offline
  await run('base offline: one GATEWAY_OFFLINE, no DEVICE_OFFLINE; restored; a dead collar still gets DEVICE_OFFLINE', async () => {
    const animal1 = (await device(c1)).animalId;
    const animal0 = (await device(c0)).animalId;
    const restoredBefore = (await allAlerts('GATEWAY_RESTORED')).length; // the 2 h jump of the duplicates step already caused one outage
    // Both collars are heard just before the base goes down: an earlier step leaves one of them silent for longer than the server's
    // cap on how much of a base outage is forgiven (GATEWAY_SUPPRESS_MAX_SEC, 2 h), and that one would rightly be reported at once.
    await world.run(6 * 60);
    base.silent = true; // power or router gone: no heartbeat, nothing is forwarded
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

  const failed = steps.filter((s) => s.status === 'FAIL').length;
  metrics.virtualMinutes = Math.round((clock.now() - t0) / 60_000);
  metrics.radio = radio.stats;
  metrics.base = { forwarded: base.stats.forwarded, backfilled: base.stats.backfilled, retransmits: base.stats.retransmits, heartbeats: base.stats.heartbeats, errors: base.stats.errors.length };
  metrics.collars = collars.map((c) => ({ code: c.code, pings: c.stats.pings, acked: c.stats.acked, minIntervalSec: c.minIntervalSeen === Infinity ? null : c.minIntervalSeen, bootId: c.bootId, seq: c.seq }));
  return { ok: failed === 0, failed, steps, metrics };
}

export function formatReport({ steps, metrics, failed }) {
  const lines = steps.map((s, i) => `${s.status.padEnd(4)}  ${i + 1}. ${s.name}${s.detail ? `\n        ${s.detail}` : ''}`);
  const count = (k) => steps.filter((s) => s.status === k).length;
  lines.push('', `metrics: ${JSON.stringify(metrics)}`, `result: ${count('PASS')} PASS, ${failed} FAIL, ${count('SKIP')} SKIP`);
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
