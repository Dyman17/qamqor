// Virtual-time radio simulation around the link state machines: the air (seeded loss + scripted faults), the collar device
// (queue, rolling airtime budget, RX1 window) and the scheduler. Nothing sleeps; time is a VirtualClock. Out of scope: RF
// propagation, CAD timing, provisioning, battery.
import { AirtimeBudget, CcmAead, MSG_NAME, TF, airtimeUs, testKey } from './lora-codec.mjs';
import { BaseRadio, CollarLink, MemStore, SenderCounters, TelemetryQueue } from './lora-link.mjs';

export const BASE_ID = 0xba5e0001;
export const RX1_DELAY_MS = 250; // RX1 opens 250 ms after the end of the uplink
export const RX1_PREAMBLE_TIMEOUT_MS = 2000; // a preamble-detection timeout: a detected frame is received to its end
export const MIN_ACCEL_SEC = 60;

export function prng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The air between collars and the base. Seeded random loss per direction plus scripted faults:
 *   script({ dir: 'ul'|'dl', code?, type?, action, times = 1 })
 *   action: 'drop' (lost), 'phyCrc' (PHY CRC fails: the radio discards it), 'corrupt' (a bit flips and the PHY CRC passes: the MIC fails),
 *           'dup' (delivered twice), 'echo' (delivered and a copy is replayed in a LATER window), 'late' (dl only: not delivered now,
 *           arrives after the frame of the next window: a reordering that the replay window must tolerate).
 */
export class Air {
  constructor(seed = 1, { ulLoss = 0, dlLoss = 0 } = {}) {
    this.rnd = prng(seed); this.ulLoss = ulLoss; this.dlLoss = dlLoss;
    this.rules = []; this.stash = new Map();
    this.stats = { ulSent: 0, ulLost: 0, dlSent: 0, dlLost: 0, crcErrors: 0, corrupted: 0, duplicated: 0 };
  }
  script(rule) { this.rules.push({ times: 1, ...rule }); return this; }
  take(dir, code, type) {
    const r = this.rules.find((x) => x.times > 0 && x.dir === dir && (x.code === undefined || x.code === code) && (x.type === undefined || x.type === type));
    if (!r) return null;
    r.times--;
    return r.action;
  }
  /** -> { frames: Buffer[] delivered now, action } */
  transmit(dir, frame, code) {
    const k = dir === 'ul' ? 'ul' : 'dl';
    this.stats[`${k}Sent`]++;
    const roll = this.rnd(); // always drawn: the same seed gives the same trace whatever the scripts do
    const action = this.take(dir, code, frame[1]);
    if (action === 'drop' || (action === null && roll < (dir === 'ul' ? this.ulLoss : this.dlLoss))) { this.stats[`${k}Lost`]++; return { frames: [], action: action ?? 'loss' }; }
    if (action === 'phyCrc') { this.stats.crcErrors++; this.stats[`${k}Lost`]++; return { frames: [], action }; }
    if (action === 'corrupt') { const b = Buffer.from(frame); b[Math.min(14, b.length - 1)] ^= 0x01; this.stats.corrupted++; return { frames: [b], action }; }
    if (action === 'dup') { this.stats.duplicated++; return { frames: [frame, frame], action }; }
    if (action === 'echo') { this.pushStash(dir, code, frame); return { frames: [frame], action }; }
    if (action === 'late') { this.pushStash(dir, code, frame); this.stats[`${k}Lost`]++; return { frames: [], action }; }
    return { frames: [frame], action: null };
  }
  pushStash(dir, code, frame) { const k = `${dir}:${code}`; const q = this.stash.get(k) ?? []; q.push(Buffer.from(frame)); this.stash.set(k, q); }
  /** Stale frames that reach the receiver in the NEXT window, after the regular one (call before transmitting in this window). */
  takeLate(dir, code) { const k = `${dir}:${code}`; const q = this.stash.get(k) ?? []; this.stash.set(k, []); return q; }
}

const pointInRing = (lat, lon, ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a.lat > lat) !== (b.lat > lat) && lon < ((b.lon - a.lon) * (lat - a.lat)) / (b.lat - a.lat) + a.lon) inside = !inside;
  }
  return inside;
};

/** One simulated collar: link state machine + queue + airtime budget + RX1 window handling. */
export class Collar {
  constructor({ code, radio, base, clock, rnd, collarId, baseId = BASE_ID, telemetryRepeats = 1, store, trace, capabilities }) {
    this.code = code; this.air = radio; this.baseRadio = base; this.clock = clock; this.rnd = rnd;
    this.collarId = collarId ?? Number(code); this.baseId = baseId;
    this.store = store ?? new MemStore(); this.aead = new CcmAead(testKey(this.collarId, baseId));
    this.link = new CollarLink(capabilities); this.txLog = []; this.queue = new TelemetryQueue(); this.budget = new AirtimeBudget();
    this.telemetryRepeats = telemetryRepeats; this.sends = new Map(); this.traceSink = trace ?? null;
    this.timeValid = true; this.dead = false; this.at = undefined; this.nextDueAt = clock.now(); this.nextSampleAt = null;
    this.stats = { uplinks: 0, kinds: {}, rx: {}, deferred: 0, samples: 0 };
    this.minGapSec = Infinity; this.lastTxStart = null; this.gaps = [];
    this.statusDue = true; this.bootAt = clock.now(); this.boots = 0;
    CollarLink.provision(this.store, true, 0);
    this.boot();
    base.addCollar({ code, collarId: this.collarId });
  }
  mono(t = this.clock.now()) { return (t - this.bootAt) >>> 0; }
  boot() {
    this.boots++;
    this.bootAt = this.clock.now();
    this.link.init(this.store, this.collarId, this.baseId);
    this.queue.init(this.link.bootId());
    this.sends = new Map(); this.nextSampleAt = null; this.statusDue = true;
    if (this.boots > 1) this.budget.startAfterReboot(this.mono());
  }
  /** Power cycle: RAM is gone (queue, partial transfer, pending acks), the store stays. */
  reboot() { this.boot(); this.nextDueAt = this.clock.now(); }
  get bootId() { return this.link.bootId(); }
  get seq() { return this.link.seqNext; }
  get cfgVersion() { return this.link.appliedConfigVersion(); }
  get pollSec() { return this.link.pollSeconds(); }

  isOutside(pos) {
    const l = this.link;
    if (!l.hasCfg || !pos) return false;
    return !pointInRing(Math.round(pos.lat * 1e7), Math.round(pos.lng * 1e7), l.cfg.vertices);
  }
  takeSample(pos, t0, mono) {
    const fix = !!pos;
    const tel = { fixTime: Math.floor(t0 / 1000), lat: fix ? Math.round(pos.lat * 1e7) : 0, lon: fix ? Math.round(pos.lng * 1e7) : 0, accuracyM: fix ? 5 : 65535, batteryMv: 3900, flags: (fix ? TF.FIX_VALID : 0) | (this.timeValid ? TF.TIME_VALID : 0) };
    this.stats.samples++;
    return this.queue.pushWithRollover(this.link, tel, mono);
  }
  log(msg) { this.traceSink?.push(`${this.clock.now() - this.traceSink.t0} ${this.code} ${msg}`); }

  /** One scheduled opportunity: (sample) -> one uplink -> RX1 -> at most one downlink. */
  async cycle(pos = this.at, { forceSample = false } = {}) {
    if (this.dead) return { sent: false, reason: 'dead' };
    const clock = this.clock, link = this.link, t0 = clock.now();
    link.setInRxWindow(false);
    if (!link.radioOk()) { this.nextDueAt = t0 + link.pollSeconds() * 1000; return { sent: false, reason: 'radio-off' }; }
    const utc = Math.floor(t0 / 1000), mono = this.mono(t0);
    link.tick(mono);
    this.queue.expire(mono, this.timeValid, utc);
    const urgent = this.isOutside(pos);
    if (forceSample || this.nextSampleAt === null || t0 >= this.nextSampleAt) {
      this.takeSample(pos, t0, mono);
      this.nextSampleAt = t0 + (urgent ? MIN_ACCEL_SEC : link.pollSeconds()) * 1000;
    }
    // current state first (see TelemetryQueue.selectForUplink): the newest sample unless this is a spare / backlog opportunity
    const sample = this.statusDue ? null : this.queue.selectForUplink(urgent);
    const built = link.buildUplink(this.aead, sample, this.statusDue, mono, this.budget);
    if (!built.frame) {
      this.stats.deferred++;
      this.nextDueAt = t0 + (this.queue.size() ? MIN_ACCEL_SEC : link.pollSeconds()) * 1000;
      this.log('defer');
      return { sent: false, reason: 'nothing-to-send-or-deferred' };
    }
    const kind = built.kind, frame = built.frame, type = frame[1];
    this.stats.uplinks++; this.stats.kinds[kind] = (this.stats.kinds[kind] ?? 0) + 1;
    if (this.lastTxStart !== null) { const gap = (t0 - this.lastTxStart) / 1000; this.gaps.push(gap); this.minGapSec = Math.min(this.minGapSec, gap); }
    this.lastTxStart = t0; this.txLog.push({ t: t0, us: built.airUs, kind });
    if (kind === 'TELEMETRY') {
      const key = `${sample.sampleBootId}:${sample.sampleSeq}`;
      const n = (this.sends.get(key) ?? 0) + 1;
      this.sends.set(key, n);
      if (n >= this.telemetryRepeats) { this.queue.popSelected(sample); this.sends.delete(key); } // no delivery confirmation exists in v1: see README
    }
    if (kind === 'STATUS') this.statusDue = false;
    const rssi = Math.round(-95 + this.rnd() * 20), snr = Math.round((this.rnd() * 12 - 4) * 10) / 10;
    // ---- uplink on the air
    link.setInRxWindow(true); // from the first instant after TX the collar listens / never transmits inside its own window
    const lateUl = this.air.takeLate('ul', this.code), lateDl = this.air.takeLate('dl', this.code);
    const up = this.air.transmit('ul', frame, this.code);
    await clock.advance(Math.ceil(built.airUs / 1000));
    let reply = null; const posts = [];
    for (const f of [...up.frames, ...lateUl]) {
      const r = this.baseRadio.onUplink(f, { rssi, snr });
      if (r.ok) { posts.push(r.post); if (r.downlink && !reply) reply = r.downlink; }
    }
    // ---- RX1: opens 250 ms after the TX end; the base answers at the very start of the window
    await clock.advance(RX1_DELAY_MS);
    let rx = null, dlType = null;
    const nowUtc = () => Math.floor(clock.now() / 1000);
    if (reply) {
      dlType = reply.type;
      const dl = this.air.transmit('dl', reply.frame, this.code);
      if (dl.frames.length) { // preamble detected inside the window: the frame is received to its END (a 255 B frame lasts 2.296 s > 2 s)
        await clock.advance(Math.ceil(reply.airUs / 1000));
        for (const f of dl.frames) rx = link.onFrame(this.aead, f, this.mono(), this.timeValid, nowUtc());
      } else { await clock.advance(RX1_PREAMBLE_TIMEOUT_MS); }
    } else { await clock.advance(RX1_PREAMBLE_TIMEOUT_MS); }
    for (const f of lateDl) { const r = link.onFrame(this.aead, f, this.mono(), this.timeValid, nowUtc()); rx = rx ?? r; this.stats.rx[`late:${r}`] = (this.stats.rx[`late:${r}`] ?? 0) + 1; }
    if (rx) this.stats.rx[rx] = (this.stats.rx[rx] ?? 0) + 1;
    link.setInRxWindow(false);
    for (const p of posts) await p(); // the base talks HTTP after the window
    const accel = urgent || link.receiving() || link.pendCfgAck || link.pendCmdAck || link.statusAfterRej || this.queue.size() > 0 || kind === 'STATUS';
    const sec = accel ? MIN_ACCEL_SEC : link.pollSeconds();
    this.nextDueAt = Math.max(t0 + sec * 1000, clock.now());
    this.log(`UL ${MSG_NAME[type]} #${built.header.txSeq}/${built.header.bootId} ${frame.length}B ${up.action ?? 'ok'} -> ${dlType === null ? 'no-DL' : `DL ${MSG_NAME[dlType]}`} ${rx ?? '-'}`);
    return { sent: true, kind, type, ul: up.action ?? 'ok', delivered: up.frames.length > 0, downlinkType: dlType, rx, header: built.header, frame };
  }
}

/** The scheduler: heartbeats on the base's cadence and every collar when its timer is due, in virtual time. */
export class World {
  constructor({ clock, base, radio, collars, air, pos, throttleHeartbeats = false, trace }) {
    this.clock = clock; this.base = base; this.radio = radio; this.collars = collars; this.air = air; this.pos = pos;
    this.throttle = throttleHeartbeats; this.hbRealTimes = []; this.nextHb = clock.now(); this.trace = trace ?? [];
  }
  where(c) { return c.at ?? this.pos?.inside; }
  async heartbeat() {
    if (this.throttle) { // the server allows 6 per real minute per key; a fast virtual run must not trip it
      const t = performance.now(); this.hbRealTimes = this.hbRealTimes.filter((x) => t - x < 60_000);
      if (this.hbRealTimes.length >= 5) return null;
      this.hbRealTimes.push(t);
    }
    const r = await this.base.heartbeat();
    await this.radio.prefetch();
    return r;
  }
  async run(sec, { heartbeats = true } = {}) {
    const end = this.clock.now() + sec * 1000;
    const results = [];
    for (;;) {
      let tNext = end, who = null;
      if (heartbeats && this.base.internet && !this.base.silent && this.nextHb <= tNext) { tNext = this.nextHb; who = 'hb'; }
      for (const c of this.collars) if (!c.dead && c.nextDueAt < tNext) { tNext = c.nextDueAt; who = c; }
      if (tNext > this.clock.now()) await this.clock.advance(Math.min(tNext, end) - this.clock.now());
      if (who === null) break;
      if (who === 'hb') { this.nextHb = this.clock.now() + 30_000; await this.heartbeat(); }
      else results.push({ collar: who, r: await who.cycle(this.where(who)) });
    }
    return results;
  }
  /** One opportunity of one collar now, with a fresh sample (the scenario decides when). */
  async pingNow(c, pos = this.where(c)) { return c.cycle(pos, { forceSample: true }); }
}

export { SenderCounters, airtimeUs };
