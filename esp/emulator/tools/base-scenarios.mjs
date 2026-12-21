// Base-side parity scenarios: JS BaseRadio (esp/emulator/lora-link.mjs) <-> C++ qc::BaseRadio (esp/core/qc_base.*).
// Exports (1) ToyAead + JsRunner: the JS side of the op language implemented in C++ by esp/core/tests/base_script.h;
//         (2) buildScenarios(seed): seeded scenarios; each op is executed on the JS side while it is generated (a mini collar model
//             reacts to the downlinks), so the op list is realistic and fully deterministic.
// The AEAD is a TOY (not cryptography): the parity question is the base logic and the frame bytes, real AES-CCM parity is ccm-kat.json.
import * as K from '../lora-codec.mjs';
import { BaseRadio, MemStore, SenderCounters } from '../lora-link.mjs';

export const BASE_ID = 0xba5e0001;
const REPLAY_KEY = (collarId) => 0x10000000 + collarId;
const REJECT_ORDER = ['RADIO_OFF', 'BASE_DOWN', 'BAD_HEADER', 'WRONG_DIRECTION', 'UNKNOWN_SENDER', 'BAD_LENGTH', 'BAD_MIC', 'BAD_PAYLOAD', 'DUPLICATE', 'TOO_OLD', 'BOOT_ROLLBACK', 'STORE_FAULT', 'REPLAY_STATE_BAD'];

export class ToyAead {
  constructor(seed) { this.key = Buffer.from(Array.from({ length: 16 }, (_, i) => (seed * 31 + i * 7 + 3) & 0xff)); }
  tag(nonce, aad, ct) {
    let h1 = 2166136261, h2 = 0x9747b28c;
    const mix = (b) => { h1 = Math.imul(h1 ^ b, 16777619) >>> 0; h2 = Math.imul(h2 ^ b, 16777619) >>> 0; };
    for (const b of this.key) mix(b);
    for (const b of nonce) mix(b);
    for (const b of aad) mix(b);
    mix(0xa5);
    for (const b of ct) mix(b);
    const t = Buffer.alloc(8); t.writeUInt32LE(h1 >>> 0, 0); t.writeUInt32LE(h2 >>> 0, 4);
    return t;
  }
  ks(nonce, i) { return this.key[i % 16] ^ nonce[i % 13] ^ ((i * 131) & 0xff); }
  seal(nonce, aad, pt) { const ct = Buffer.from(pt.map((b, i) => b ^ this.ks(nonce, i))); return { ct, tag: this.tag(nonce, aad, ct) }; }
  open(nonce, aad, ct, tag) {
    if (!this.tag(nonce, aad, ct).equals(Buffer.from(tag))) return null;
    return Buffer.from(ct.map((b, i) => b ^ this.ks(nonce, i)));
  }
}

/** The JS side of the op language. exec(line) -> Promise<string>. */
export class JsRunner {
  constructor() { this.now = 0; this.base = null; this.prov = []; }
  async exec(line) {
    const [op, ...a] = line.split(' ');
    switch (op) {
      case 'INIT': {
        this.store = new MemStore(); SenderCounters.provision(this.store); this.prov = [];
        this.http = { cache: new Map(), cfg: new Map(), outcomes: [], silent: false, last: null, addOutcome(o) { this.outcomes.push(o); }, async receiveUl(p) { this.last = p; }, async fetchConfig() {} };
        this.clock = { now: () => this.now };
        this.baseId = Number(a[0]); this.base = new BaseRadio({ baseId: Number(a[0]), store: this.store, clock: this.clock, http: this.http });
        return `INIT ok boot=${this.base.counters.boot}`;
      }
      case 'TIME': this.now = Number(a[0]); return 'TIME';
      case 'ADD': case 'REKEY': {
        const id = Number(a[1]);
        if (op === 'REKEY') this.store.m.delete(REPLAY_KEY(id)); // C++ add-collar with a new key starts a fresh replay window
        const c = this.base.addCollar({ code: a[0], collarId: id });
        c.aead = new ToyAead(Number(a[2]));
        if (op === 'ADD' && !this.prov.some((p) => p.id === id)) this.prov.push({ code: a[0], id, seed: Number(a[2]) });
        else if (op === 'REKEY') { const p = this.prov.find((q) => q.id === id); if (p) p.seed = Number(a[2]); }
        return `${op} ok`;
      }
      case 'CACHE': {
        const c = this.http.cache.get(a[0]) ?? {};
        c.cfgVersion = Number(a[1]); c.clear = a[2] === '1'; c.offeredAt = Number(a[3]); this.http.cache.set(a[0], c); return 'CACHE';
      }
      case 'CMD': {
        const c = this.http.cache.get(a[0]) ?? {};
        c.command = { seq: Number(a[1]), commandByte: a[2] === '-' ? null : Number(a[2]), argument: Number(a[3]), expiresAt: new Date(Number(a[4]) * 1000).toISOString() };
        this.http.cache.set(a[0], c); return 'CMD';
      }
      case 'NOCMD': { const c = this.http.cache.get(a[0]); if (c) delete c.command; return 'NOCMD'; }
      case 'BLOB': {
        const bytes = Buffer.from(a[2] ?? '', 'hex'); this.http.cfg.set(a[0], { version: Number(a[1]), bytes });
        return bytes.length > K.MAX_BLOB ? 'BLOB oversize' : 'BLOB';
      }
      case 'NOBLOB': this.http.cfg.delete(a[0]); return 'NOBLOB';
      case 'FAULT': if (a[0] === 'wrongBlobCrc') this.base.faults.wrongBlobCrc = Number(a[1]); else this.base.faults.flipFragmentBit = Number(a[1]); return 'FAULT';
      case 'SILENT': this.http.silent = a[0] === '1'; return 'SILENT';
      case 'BUDGETREC': this.base.budget.record(Number(a[0]) >>> 0, Number(a[1])); return 'BUDGETREC';
      case 'CORRUPT': { const r = this.store.m.get(REPLAY_KEY(Number(a[0]))); if (r && Number(a[1]) < r.length) r[Number(a[1])] ^= 1; return 'CORRUPT'; }
      case 'COLD': {   // power cycle: a new BaseRadio over the same store; the collars are registered again in provisioning order; undelivered outcomes are RAM and are lost
        this.http.outcomes = [];
        this.base = new BaseRadio({ baseId: this.base.baseId ?? this.baseId, store: this.store, clock: this.clock, http: this.http });
        for (const p of this.prov) { const c = this.base.addCollar({ code: p.code, collarId: p.id }); c.aead = new ToyAead(p.seed); }
        return `COLD boot=${this.base.counters.boot} bad=0`;
      }
      case 'REBOOT': { const ok = this.base.reboot(); return `REBOOT ${ok ? 'ok' : 'off'} boot=${this.base.counters.boot}`; }
      case 'STOREFAIL': this.store.failAllWrites = a[0] === '1'; return 'STOREFAIL';
      case 'SETTLE': this.http.outcomes.length = 0; return 'SETTLE';
      case 'UL': {
        this.http.last = null;
        const r = this.base.onUplink(Buffer.from(a[0], 'hex'));
        if (!r.ok) return `UL ${r.reason}`;
        await r.post();
        const d = r.downlink;
        let s = `UL ok ${d ? d.frame.toString('hex') : '-'} ${d ? d.airUs : 0} ${d ? d.type : 0} `;
        const k = this.http.last;
        if (!k) return `${s}-`;
        const fix = k.latitude !== undefined;
        return `${s}p:${k.seq}:${k.bootId}:${k.timeValid === false ? 0 : 1}:${fix ? 1 : 0}:${fix ? Math.round(k.latitude * 1e7) : 0}:${fix ? Math.round(k.longitude * 1e7) : 0}:${fix ? (k.accuracy ?? -1) : -1}:${k.cfgVersion ?? -1}:${k.sampleTimeMs ?? -1}`;
      }
      case 'DUMP': {
        const lines = ['DUMP'];
        for (const o of this.http.outcomes) lines.push(`OUT ${o.code} ${o.kind} ${o.kind === 'cmd' ? o.ackCmd : o.ackCfg} ${o.kind === 'cmd' ? o.ackCmdStatus : o.ackCfgStatus} ${o.cfgVersion ?? -1} ${o.bootId} ${o.txSeq} ${o.holdUntil ?? -1}`);
        for (const e of this.base.events.slice(-32)) {
          const [x, y] = e.kind.startsWith('command') ? [e.seq, 0] : e.kind === 'transfer-rejected' ? [e.version, e.status] : e.kind.startsWith('transfer') ? [e.version, 0] : [e.type, 0];
          lines.push(`EV ${e.t} ${e.kind} ${e.code ?? '-'} ${x} ${y}`);
        }
        const st = this.base.stats;
        let s = `ST rx=${st.rx} down=${st.downlinks} deferred=${st.budgetDeferred} ok=${this.base.radioOk() ? 1 : 0}`;
        for (const r of REJECT_ORDER) if (st.rejected[r]) s += ` ${r}=${st.rejected[r]}`;
        lines.push(s);
        return lines.join('\n');
      }
      default: return `?? ${op}`;
    }
  }
}

// ------------------------------------------------------------------------------------------------ seeded generation
export function prng(seed) {
  let a = seed >>> 0;
  const r = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  r.int = (n) => Math.floor(r() * n); r.pick = (xs) => xs[r.int(xs.length)]; r.chance = (p) => r() < p;
  return r;
}

const fenceBlob = (version, { n = 5, validUntil = 1900000000, flags = 1, lat = 436500000, lon = 511500000 } = {}) => {
  const vertices = Array.from({ length: n }, (_, i) => { const a = (2 * Math.PI * i) / n, r = i % 2 ? 150000 : 250000; return { lat: lat + Math.round(r * Math.sin(a)), lon: lon + Math.round(r * Math.cos(a)) }; });
  return K.buildConfigBlob({ version, vertices, boundaryMarginM: 3, validUntil, policyFlags: flags });
};

class Scenario {
  constructor(name, { allowDiff = false } = {}) { this.name = name; this.ops = []; this.results = []; this.run = new JsRunner(); this.allowDiff = allowDiff; this.t = 1_000_000; }
  async op(line) { this.ops.push(line); const r = await this.run.exec(line); this.results.push(r); return r; }
  async time(ms) { this.t = ms; return this.op(`TIME ${ms}`); }
  async advance(ms) { return this.time(this.t + ms); }
  async dump() { return this.op('DUMP'); }
}

/** A mini collar: just enough of the real collar's behaviour to produce realistic uplinks in answer to the base's downlinks. */
class SimCollar {
  constructor(S, code, id, seed, boot = 1) {
    Object.assign(this, { S, code, id, seed, boot, seq: 0, applied: 0, appliedClear: false, rx: null, pending: [], sampleSeq: 0, lastCmd: 0, nextCfgStatus: null, poll: 300 });
    this.aead = new ToyAead(seed);
  }
  frame(payload, { boot, seq, sender } = {}) {
    const pt = K.encodePayload(payload);
    if (!pt) throw new Error(`generator built an unencodable payload ${JSON.stringify(payload)}`);
    return K.sealFrame(this.aead, { version: 1, type: payload.type, senderId: sender ?? this.id, bootId: boot ?? this.boot, txSeq: seq ?? this.seq++ }, pt);
  }
  telemetry(o = {}) {
    return { type: 1, sampleBootId: this.boot, sampleSeq: this.sampleSeq++ & 0xffff, fixTime: 1_800_000_000 + this.S.t / 1000 | 0, lat: 436500000 + o.dlat, lon: 511500000 + o.dlon, accuracyM: o.acc ?? 5, batteryMv: 3900, flags: o.flags ?? 3, ...o.over };
  }
  status() { return { type: 0x21, configVersion: this.applied, lastCmdSeq: this.lastCmd }; }
  next(rnd) {
    if (this.pending.length) return this.pending.shift();
    if (rnd.chance(0.15)) return this.status();
    const f = rnd.pick([3, 3, 3, 1, 2, 0, 7]);
    return this.telemetry({ dlat: rnd.int(2000) - 1000, dlon: rnd.int(2000) - 1000, acc: rnd.pick([5, 12, 65535, 0]), flags: f });
  }
  react(downHex) {
    const o = K.openFrame(this.aead, Buffer.from(downHex, 'hex'));
    if (o.result !== 'OK') return;
    const p = K.decodePayload(o.header.type, o.pt); if (!p) return;
    const ack = (status) => this.pending.push({ type: 0x13, configVersion: p.configVersion, status });
    switch (p.type) {
      case 0x10:
        if (p.configVersion <= this.applied) { ack(K.CFG_STATUS.REJ_VERSION); break; }
        this.rx = { version: p.configVersion, total: p.totalBytes, count: p.fragmentCount, crc: p.blobCrc, frags: new Map() };
        this.pending.push({ type: 0x14, configVersion: p.configVersion, mask: 0, state: 1 }); break;
      case 0x11:
        if (!this.rx || this.rx.version !== p.configVersion) break;
        this.rx.frags.set(p.index, p.data);
        this.pending.push({ type: 0x14, configVersion: p.configVersion, mask: [...this.rx.frags.keys()].reduce((m, i) => m | (1 << i), 0), state: 1 }); break;
      case 0x12: {
        if (this.rx && this.rx.version === p.configVersion) {
          const full = this.rx.frags.size === this.rx.count;
          const blob = full ? Buffer.concat([...Array(this.rx.count).keys()].map((i) => this.rx.frags.get(i))) : null;
          const st = this.nextCfgStatus ?? (!full ? K.CFG_STATUS.REJ_LENGTH : K.crc32(blob) !== this.rx.crc ? K.CFG_STATUS.REJ_CRC : K.CFG_STATUS.APPLIED);
          this.nextCfgStatus = null;
          if (st === K.CFG_STATUS.APPLIED) { this.applied = p.configVersion; this.appliedClear = false; this.rx = null; }
          ack(st);
        } else if (p.configVersion === this.applied && !this.appliedClear) ack(K.CFG_STATUS.APPLIED);
        else if (p.configVersion < this.applied) ack(K.CFG_STATUS.REJ_VERSION);
        break;
      }
      case 0x15:
        if (p.configVersion < this.applied) { ack(K.CFG_STATUS.REJ_VERSION); break; }
        this.applied = p.configVersion; this.appliedClear = true; this.rx = null; ack(this.nextCfgStatus ?? K.CFG_STATUS.APPLIED); this.nextCfgStatus = null; break;
      case 0x20:
        if (p.cmdSeq !== this.lastCmd) this.lastCmd = p.cmdSeq;
        this.pending.push({ type: 2, cmdSeq: p.cmdSeq, status: p.argument < 60 ? K.CMD_STATUS.REJ_ARGUMENT : K.CMD_STATUS.APPLIED, appliedConfigVersion: this.applied });
        if (p.argument >= 60) this.poll = p.argument;
        break;
      default: break;
    }
  }
  reboot() { this.boot++; this.seq = 0; this.sampleSeq = 0; this.rx = null; this.pending = []; }
}

const flip = (hex, byte, bit = 0) => { const b = Buffer.from(hex, 'hex'); b[byte % b.length] ^= 1 << bit; return b.toString('hex'); };

/** One uplink cycle: time step, uplink (possibly lost / mutated), downlink delivered to the collar unless lost. Returns the UL result. */
async function cycle(S, rnd, c, { step = 60_000, ulLoss = 0, dlLoss = 0, payload, mutate, frameOpts } = {}) {
  await S.advance(step);
  const p = payload ?? c.next(rnd);
  const hex = c.frame(p, frameOpts).toString('hex');
  if (rnd.chance(ulLoss)) return 'LOST';
  const res = await S.op(`UL ${mutate ? mutate(hex) : hex}`);
  const m = /^UL ok (\S+) /.exec(res);
  if (m && m[1] !== '-' && !rnd.chance(dlLoss)) c.react(m[1]);
  return res;
}

export async function buildScenarios(seed = 20261221) {
  const rnd = prng(seed);
  const out = [];
  const start = async (name, collars, opts) => {
    const S = new Scenario(name, opts);
    await S.op(`INIT ${BASE_ID}`); await S.time(S.t);
    const cs = [];
    for (const [i, [code, id]] of collars.entries()) { await S.op(`ADD ${code} ${id} ${i + 1}`); cs.push(new SimCollar(S, code, id, i + 1)); }
    return [S, ...cs];
  };
  const done = async (S) => { await S.dump(); out.push(S); };
  const offerFence = async (S, c, version, o) => { const b = fenceBlob(version, o); await S.op(`BLOB ${c.code} ${version} ${b.toString('hex')}`); await S.op(`CACHE ${c.code} ${version} 0 ${S.t}`); return b; };

  // 1. telemetry in all flag combinations, no config, no command
  { const [S, c] = await start('telemetry-basic', [['11111111', 1001]]);
    for (let i = 0; i < 24; i++) await cycle(S, rnd, c, { payload: c.telemetry({ dlat: i * 100, dlon: -i * 50, flags: [3, 1, 2, 0, 7, 5, 6][i % 7], acc: [5, 65535, 0, 300][i % 4] }) });
    await cycle(S, rnd, c, { payload: c.status() }); await done(S); }

  // 2. a lossless fence transfer, then a fence replacement, then a clear
  { const [S, c] = await start('fence-transfer-lossless', [['11111111', 1001]]);
    await offerFence(S, c, 1);
    for (let i = 0; i < 12; i++) await cycle(S, rnd, c);
    await S.dump(); await offerFence(S, c, 2, { n: 8, lat: 436510000 });
    for (let i = 0; i < 12; i++) await cycle(S, rnd, c);
    await S.dump(); await S.op(`CACHE ${c.code} 3 1 ${S.t}`);
    for (let i = 0; i < 10; i++) await cycle(S, rnd, c);
    await done(S); }

  // 3. lossy radio: uplinks and downlinks are lost at random (seeded)
  for (const [name, ul, dl] of [['fence-transfer-lossy-light', 0.15, 0.15], ['fence-transfer-lossy-heavy', 0.35, 0.4]]) {
    const [S, c] = await start(name, [['22222222', 2002]]);
    await offerFence(S, c, 5, { n: 40 }); // 3 fragments
    for (let i = 0; i < 60; i++) { await cycle(S, rnd, c, { ulLoss: ul, dlLoss: dl }); if (i % 20 === 19) await S.dump(); }
    await done(S);
  }

  // 4. commands: offered, answered, expired, unencodable, rejected argument, same seq again
  { const [S, c] = await start('commands', [['33333333', 3003]]);
    const exp = Math.floor(S.t / 1000) + 3600;
    await S.op(`CMD ${c.code} 7 1 120 ${exp}`);
    for (let i = 0; i < 4; i++) await cycle(S, rnd, c);
    await S.dump(); await S.op(`CMD ${c.code} 8 1 30 ${exp}`);                // argument under the floor: the COLLAR rejects it
    for (let i = 0; i < 4; i++) await cycle(S, rnd, c);
    await S.op(`CMD ${c.code} 9 1 90 ${Math.floor(S.t / 1000) - 5}`); await cycle(S, rnd, c);   // expired at the base
    await S.op(`CMD ${c.code} 10 - 90 ${exp}`); await cycle(S, rnd, c);       // unencodable (no command byte)
    await S.op(`CMD ${c.code} 11 1 600 ${exp}`);                                // a command while a config transfer is mid-flight
    await offerFence(S, c, 1, { n: 20 });
    for (let i = 0; i < 14; i++) await cycle(S, rnd, c);
    await S.op(`NOCMD ${c.code}`); for (let i = 0; i < 3; i++) await cycle(S, rnd, c);
    await done(S); }

  // 5. replay and bad frames
  { const [S, c] = await start('replay-and-bad-frames', [['44444444', 4004]]);
    const t0 = c.frame(c.telemetry({ dlat: 0, dlon: 0 }), { boot: 5, seq: 100 }).toString('hex');
    await S.advance(1000); await S.op(`UL ${t0}`); await S.op(`UL ${t0}`);                                  // accepted, duplicate
    for (const seq of [101, 99, 130, 98, 70, 69, 131, 129, 129]) { await S.advance(500); await S.op(`UL ${c.frame(c.telemetry({ dlat: seq, dlon: 0 }), { boot: 5, seq }).toString('hex')}`); }
    await S.op(`UL ${c.frame(c.telemetry({ dlat: 1, dlon: 1 }), { boot: 4, seq: 500 }).toString('hex')}`);   // boot rollback
    await S.op(`UL ${c.frame(c.telemetry({ dlat: 2, dlon: 2 }), { boot: 6, seq: 0 }).toString('hex')}`);     // new boot
    await S.op(`UL ${c.frame(c.telemetry({ dlat: 3, dlon: 3 }), { boot: 6, seq: 65535 }).toString('hex')}`);
    await S.op(`UL ${c.frame(c.telemetry({ dlat: 3, dlon: 3 }), { boot: 7, seq: 0 }).toString('hex')}`);
    const good = c.frame(c.telemetry({ dlat: 4, dlon: 4 }), { boot: 7, seq: 1 }).toString('hex');
    for (let i = 0; i < good.length / 2; i += 3) await S.op(`UL ${flip(good, i, i % 8)}`);                  // a flipped bit anywhere: header, ciphertext or tag
    await S.op(`UL ${good.slice(0, 20)}`); await S.op(`UL ${good.slice(0, -2)}`); await S.op(`UL ${good + '00'}`); await S.op('UL 00');
    await S.op(`UL ${c.frame(c.status(), { boot: 8, seq: 0, sender: 4005 }).toString('hex')}`);               // unknown sender (sealed with the right key, wrong id)
    const dl = K.sealFrame(c.aead, { version: 1, type: 0x20, senderId: 4004, bootId: 9, txSeq: 0 }, K.encodePayload({ type: 0x20, cmdSeq: 1, command: 1, argument: 90, expiresAt: 5 }));
    await S.op(`UL ${dl.toString('hex')}`);                                                                  // a downlink type on the uplink path
    const badPt = K.sealFrame(c.aead, { version: 1, type: 0x01, senderId: 4004, bootId: 9, txSeq: 1 }, Buffer.from([1, 2, 3]));
    await S.op(`UL ${badPt.toString('hex')}`);
    await S.op('SILENT 1'); await S.op(`UL ${good}`); await S.op('SILENT 0'); await S.op(`UL ${good}`);
    await done(S); }

  // 6. base reboot in the middle of a transfer; replay survives, boot id of the base moves; budget is pre-charged
  { const [S, c] = await start('base-reboot', [['55555555', 5005]]);
    await offerFence(S, c, 1, { n: 40 });
    for (let i = 0; i < 4; i++) await cycle(S, rnd, c);
    const last = c.frame(c.status(), { boot: c.boot, seq: c.seq }).toString('hex'); c.seq++;
    await S.advance(1000); await S.op(`UL ${last}`);
    await S.advance(1000); await S.op('REBOOT'); await S.op(`UL ${last}`);                                    // replay after the reboot
    for (let i = 0; i < 10; i++) await cycle(S, rnd, c, { step: 20_000 });                                    // budget pre-charged: some downlinks are deferred
    await S.advance(3_700_000); for (let i = 0; i < 6; i++) await cycle(S, rnd, c);
    await S.op('REBOOT'); await S.op('REBOOT');
    for (let i = 0; i < 6; i++) await cycle(S, rnd, c);
    { const old = c.frame(c.status(), { boot: c.boot, seq: c.seq }).toString('hex'); c.seq++; await S.advance(1000); await S.op(`UL ${old}`);
      await S.advance(1000); await S.op('COLD'); await S.op(`UL ${old}`);       // COLD BOOT: a new BaseRadio over the same store still knows the replay window
      for (let i = 0; i < 3; i++) await cycle(S, rnd, c); }
    await done(S); }

  // 7. key replacement (higher boot after provisioning of the collar with a new key)
  { const [S, c] = await start('key-replace', [['66666666', 6006]]);
    for (let i = 0; i < 3; i++) await cycle(S, rnd, c);
    await S.op(`REKEY ${c.code} ${c.id} 99`);
    for (let i = 0; i < 2; i++) await cycle(S, rnd, c);                                                       // old key: BAD_MIC
    const c2 = new SimCollar(S, c.code, c.id, 99, 20);
    for (let i = 0; i < 3; i++) await cycle(S, rnd, c2);
    await offerFence(S, c2, 4); for (let i = 0; i < 12; i++) await cycle(S, rnd, c2);
    await done(S); }

  // 8. airtime budget: filled, deferred, recovered
  { const [S, c] = await start('budget', [['77777777', 7007]]);
    await offerFence(S, c, 1, { n: 20 }); await S.op('CMD 77777777 1 1 120 99999999');
    for (let i = 0; i < 3; i++) await cycle(S, rnd, c);
    await S.op(`BUDGETREC ${S.t} 35000000`);
    for (let i = 0; i < 6; i++) await cycle(S, rnd, c, { step: 30_000 });
    await S.dump(); await S.advance(3_700_000);
    for (let i = 0; i < 12; i++) await cycle(S, rnd, c);
    await done(S); }

  // 9. a damaged transfer: wrong CRC from the base, flipped fragment bit, retry after cooldown + new offer, retry limit
  { const [S, c] = await start('reject-and-retry', [['88888888', 8008]]);
    await offerFence(S, c, 1, { n: 40 }); await S.op('FAULT wrongBlobCrc 1');
    for (let i = 0; i < 12; i++) await cycle(S, rnd, c);                                                      // REJ_CRC, terminal
    await S.dump(); await S.advance(400_000); await S.op(`CACHE ${c.code} 1 0 ${S.t}`);                       // re-offered after the cooldown
    await S.op('FAULT flipFragmentBit 1');
    for (let i = 0; i < 12; i++) await cycle(S, rnd, c);
    for (let k = 0; k < 4; k++) { await S.advance(400_000); await S.op(`CACHE ${c.code} 1 0 ${S.t}`); await S.op('FAULT wrongBlobCrc 1'); for (let i = 0; i < 8; i++) await cycle(S, rnd, c); }
    await S.dump();
    await offerFence(S, c, 2, { n: 20 }); for (let i = 0; i < 12; i++) await cycle(S, rnd, c);                // a NEW version starts clean
    c.nextCfgStatus = K.CFG_STATUS.REJ_GEOMETRY;
    await offerFence(S, c, 3, { n: 20 }); for (let i = 0; i < 12; i++) await cycle(S, rnd, c);                // GEOMETRY from the collar: terminal
    await S.advance(400_000); await S.op(`CACHE ${c.code} 3 0 ${S.t}`); for (let i = 0; i < 4; i++) await cycle(S, rnd, c);
    await done(S); }

  // 10. rejected version: the collar holds a HIGHER one (hold until STATUS tells), then reports it
  { const [S, c] = await start('rejected-version', [['99999999', 9009]]);
    c.applied = 9; await S.op(`BLOB ${c.code} 5 ${fenceBlob(5).toString('hex')}`); await S.op(`CACHE ${c.code} 5 0 ${S.t}`);
    await cycle(S, rnd, c, { payload: { type: 0x13, configVersion: 5, status: K.CFG_STATUS.REJ_VERSION } });
    await S.dump(); await cycle(S, rnd, c, { payload: c.status() }); await cycle(S, rnd, c, { payload: { type: 0x13, configVersion: 6, status: K.CFG_STATUS.REJ_VERSION } });
    await cycle(S, rnd, c, { payload: { type: 0x14, configVersion: 9, mask: 0, state: 0 } });
    await cycle(S, rnd, c, { payload: c.status() });
    await done(S); }

  // 11. fence vs clear of the SAME version (mismatch), then reconcile beacons
  { const [S, c] = await start('mismatch-and-beacon', [['10101010', 1010]]);
    await offerFence(S, c, 1); for (let i = 0; i < 12; i++) await cycle(S, rnd, c);
    await S.dump(); await S.op(`CACHE ${c.code} 1 1 ${S.t}`);                                                 // the server says: v1 is a CLEAR now
    for (let i = 0; i < 6; i++) await cycle(S, rnd, c, { payload: c.status() });
    await S.op(`CACHE ${c.code} 1 0 ${S.t}`);
    for (let i = 0; i < 6; i++) await cycle(S, rnd, c, { payload: c.status() });
    c.reboot(); await S.op(`CACHE ${c.code} 1 0 ${S.t}`);
    for (let i = 0; i < 4; i++) await cycle(S, rnd, c, { payload: c.status(), frameOpts: { boot: c.boot, seq: i } });   // beacon: STATUS of exactly the server's version
    await S.op(`CACHE ${c.code} 2 0 ${S.t}`); await S.op(`NOBLOB ${c.code}`);                                  // newer version pending but its blob not fetched yet
    for (let i = 0; i < 4; i++) await cycle(S, rnd, c, { payload: c.status() });
    await S.op(`BLOB ${c.code} 2 ${Buffer.alloc(600, 7).toString("hex")}`); for (let i = 0; i < 4; i++) await cycle(S, rnd, c);       // 80 vertices: blob over the limit
    await S.op(`BLOB ${c.code} 2 ${fenceBlob(2).toString('hex').slice(0, 30)}`); for (let i = 0; i < 4; i++) await cycle(S, rnd, c);       // truncated blob: refused
    await done(S); }

  // 12. several collars, interleaved, with a shared base budget
  { const [S, c1, c2, c3] = await start('multi-collar', [['11110001', 101], ['11110002', 102], ['11110003', 103]]);
    await offerFence(S, c1, 1, { n: 30 }); await offerFence(S, c2, 2, { n: 12 }); await S.op(`CACHE ${c3.code} 4 1 ${S.t}`); await S.op(`CMD ${c1.code} 3 1 150 ${Math.floor(S.t / 1000) + 9000}`);
    for (let i = 0; i < 40; i++) { await cycle(S, rnd, rnd.pick([c1, c2, c3]), { step: 25_000, ulLoss: 0.1, dlLoss: 0.1 }); if (i % 13 === 12) await S.dump(); }
    await done(S); }

  // 13. INTENDED DIVERGENCE (plan 4.1 / finding В12): a damaged replay record. C++ fails closed, JS takes an empty window.
  { const [S, c] = await start('corrupt-replay-intended-divergence', [['12121212', 1212]], { allowDiff: true });
    for (let i = 0; i < 4; i++) await cycle(S, rnd, c);
    const old = c.frame(c.telemetry({ dlat: 0, dlon: 0 }), { boot: 1, seq: 1 }).toString('hex');
    await S.op('CORRUPT 1212 2'); await S.op('REBOOT');
    await S.op(`UL ${old}`);                                                                                   // a REPLAY of an old frame: C++ drops (state BAD), JS accepts
    await cycle(S, rnd, c); await S.dump(); await done(S); }

  // 13b. store faults: a replay write that fails turns the radio off BEFORE any answer; a counter write that fails at reboot keeps it off
  { const [S, c] = await start('store-faults', [['13131313', 1313]]);
    await S.op('CMD 13131313 1 1 120 99999999');
    for (let i = 0; i < 3; i++) await cycle(S, rnd, c);
    await S.op('STOREFAIL 1'); await cycle(S, rnd, c); await S.op('STOREFAIL 0'); await cycle(S, rnd, c); await S.dump();
    await S.op('STOREFAIL 1'); await S.op('REBOOT'); await S.op('STOREFAIL 0'); await cycle(S, rnd, c);
    await S.op('REBOOT'); c.pending = []; for (let i = 0; i < 3; i++) await cycle(S, rnd, c, { frameOpts: { boot: 3, seq: 50 + i } });
    await done(S); }

  // 14. seeded fuzz: random mixture of everything above, several collars
  for (let k = 0; k < 3; k++) {
    const [S, ...cs] = await start(`fuzz-${k}`, [['20000001', 201], ['20000002', 202], ['20000003', 203]]);
    for (let i = 0; i < 160; i++) {
      const c = rnd.pick(cs), r = rnd();
      if (r < 0.62) await cycle(S, rnd, c, { step: rnd.pick([1000, 20_000, 60_000, 300_000]), ulLoss: 0.1, dlLoss: 0.15 });
      else if (r < 0.68) await offerFence(S, c, 1 + rnd.int(6), { n: rnd.pick([3, 5, 12, 40, 63]) });
      else if (r < 0.72) await S.op(`CACHE ${c.code} ${rnd.int(7)} ${rnd.pick([0, 0, 1])} ${S.t}`);
      else if (r < 0.77) await S.op(`CMD ${c.code} ${1 + rnd.int(40)} ${rnd.pick([1, 1, 1, '-'])} ${rnd.pick([30, 60, 120, 900])} ${Math.floor(S.t / 1000) + rnd.pick([-100, 100, 5000])}`);
      else if (r < 0.79) await S.op(`NOCMD ${c.code}`);
      else if (r < 0.81) await S.op('REBOOT');
      else if (r < 0.83) { c.reboot(); }
      else if (r < 0.86) await S.op(`BUDGETREC ${S.t} ${rnd.pick([500000, 5_000_000, 30_000_000])}`);
      else if (r < 0.88) await S.op(`FAULT ${rnd.pick(['wrongBlobCrc', 'flipFragmentBit'])} 1`);
      else if (r < 0.91) await cycle(S, rnd, c, { mutate: (h) => flip(h, rnd.int(h.length / 2), rnd.int(8)) });
      else if (r < 0.93) { c.nextCfgStatus = rnd.pick([1, 2, 3, 4]); }
      else if (r < 0.95) await S.advance(rnd.pick([200_000, 400_000, 3_700_000]));
      else if (r < 0.97) await S.op('SETTLE');
      else await S.dump();
    }
    await done(S);
  }
  return out;
}
