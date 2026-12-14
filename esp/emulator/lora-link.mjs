// Link layer of the emulator: a port of esp/core/qc_link.* (CollarLink, baseNextAction), qc_queue.* (TelemetryQueue) plus the
// base-side radio state machine (BaseRadio). State machines only: no HTTP, no timers; time is always passed in.
// Status: emulator code, not tested on hardware. Wire contract: docs/architecture/lora-protocol.md.
import {
  AirtimeBudget, BLOB_FIXED, CFG_STATUS, CMD_SET_POLL_SECONDS, CMD_STATUS, HEADER_LEN, MAX_BLOB, MAX_FRAGMENTS, MAX_FRAME, MIC_LEN, MIN_VERTICES, MSG, PROG, ReplayWindow, TF,
  airtimeUs, airtimeUsForPlaintext, blobProtectionAvailable, crc32, decodeHeader, decodePayload, directionOf, encodePayload,
  fragmentCountFor, fragmentLen, fragmentOffset, openFrame, parseConfigBlob, sealFrame, testKey, CcmAead, FRAG_DATA, u32,
} from './lora-codec.mjs';

export const MIN_POLL_SECONDS = 60;
export const DEFAULT_POLL_SECONDS = 300;
export const XFER_TIMEOUT_MS = 30 * 60 * 1000;
export const BASE_MAX_DOWNLINKS = 12;
export const SR = Object.freeze({ BOOT_COUNTER: 1, TX_STATE: 2, REPLAY_BASE: 3, CMD_STATE: 4, CONFIG_ACTIVE: 5, GOVERNOR: 6 });
export const RADIO_OFF = Object.freeze({ NONE: 0, COUNTER: 1, SEQ_EXHAUSTED: 2, STORE: 3 });

// ---------------------------------------------------------------- persistent store with failure injection (the NVS)
export class MemStore {
  constructor() { this.m = new Map(); this.writes = 0; this.failWriteAfter = -1; this.failAllWrites = false; this.failAllReads = false; this.failReadOf = -1; this.failWriteOf = -1; }
  read(id) {
    if (this.failAllReads || this.failReadOf === id) return { r: 'ERROR' };
    const b = this.m.get(id);
    return b ? { r: 'OK', buf: Buffer.from(b) } : { r: 'NOT_FOUND' };
  }
  write(id, buf) {
    if (this.failAllWrites || this.failWriteOf === id || (this.failWriteAfter >= 0 && this.writes >= this.failWriteAfter)) return false;
    this.m.set(id, Buffer.from(buf)); this.writes++;
    return true;
  }
}

const sealRecord = (p) => { const o = Buffer.alloc(p.length + 4); p.copy(o); o.writeUInt32LE(crc32(p), p.length); return o; };
const openRecord = (b, want) => b.length === want + 4 && b.readUInt32LE(want) === crc32(b.subarray(0, want));
const CLEAR_MAGIC = Buffer.from('CLR1');
const CLEAR_REC_LEN = 12;
const NO_CMD_STATUS = 0xff;
const PROV_MAGIC = Buffer.from('PROV'); // BOOT_COUNTER marker of an interrupted provisioning: 'PROV' || start u32 || crc32 (12 bytes)
const PROV_REC_LEN = 12;

function lengthsConsistent(total, count) {
  if (total < BLOB_FIXED + 8 * MIN_VERTICES || total > MAX_BLOB) return false;
  if ((total - BLOB_FIXED) % 8 !== 0) return false;
  return count >= 1 && count <= MAX_FRAGMENTS && count === fragmentCountFor(total);
}

// ---------------------------------------------------------------- the collar link (qc::CollarLink)
export class CollarLink {
  /**
   * ONE-SHOT provisioning after a NEW key was installed. false = keep the radio OFF (see qc_link.h). THE COUNTER NEVER GOES BACK for one
   * collar identity: it is written as max(readable old counter, bootFloor). `bootFloor` = the last boot id the SERVER knows for this
   * collar (the provisioning tool must read it from the server), 0 for a brand new collar, `undefined` = not stated: then an unreadable
   * old counter (erased, corrupt, unreadable) makes provision() refuse. An interrupted run leaves a marker that carries the start value.
   */
  static provision(store, newKeyInstalled = false, bootFloor = undefined) {
    if (!store) return false;
    const r = store.read(SR.BOOT_COUNTER);
    if (r.r === 'ERROR') return false;
    let known = false, old = 0;
    if (r.r === 'OK' && openRecord(r.buf, 4)) {
      if (!newKeyInstalled) return false;
      known = true; old = r.buf.readUInt32LE(0);
    } else if (r.r === 'OK' && r.buf.length === PROV_REC_LEN && openRecord(r.buf, 8) && r.buf.subarray(0, 4).equals(PROV_MAGIC)) {
      known = true; old = r.buf.readUInt32LE(4); // an earlier provisioning was interrupted: its chosen start is the floor
    }
    const stated = bootFloor !== undefined && bootFloor !== null;
    if (!known && !stated) return false;
    const start = Math.max(old, stated ? bootFloor >>> 0 : 0);
    if (start === 0xffffffff) return false;
    if (r.r === 'OK') {
      const p = Buffer.alloc(8); PROV_MAGIC.copy(p); p.writeUInt32LE(start, 4);
      if (!store.write(SR.BOOT_COUNTER, sealRecord(p))) return false;
    }
    if (!store.write(SR.REPLAY_BASE, sealRecord(new ReplayWindow().serialize()))) return false;
    const c = Buffer.alloc(14); c[11] = NO_CMD_STATUS; c.writeUInt16LE(DEFAULT_POLL_SECONDS, 12);
    if (!store.write(SR.CMD_STATE, sealRecord(c))) return false;
    const z = Buffer.alloc(4); z.writeUInt32LE(start);
    return store.write(SR.BOOT_COUNTER, sealRecord(z));
  }

  /** caps.clear = this firmware knows CONFIG_CLEAR 0x15 (a proposed extension, NOT approved by the owner). Without it 0x15 fails header validation like any unknown type. */
  constructor(caps = {}) { this.caps = { clear: true, ...caps }; this.off = RADIO_OFF.STORE; this.store = null; this.inRx = false; }

  init(store, collarId, baseId) {
    this.store = store; this.collarId = collarId >>> 0; this.baseId = baseId >>> 0; this.off = RADIO_OFF.NONE;
    this.boot = 0; this.txBoot = 0; this.counterLast = 0; this.seqNext = 0; this.replay = new ReplayWindow();
    this.hasCfg = false; this.cfg = null; this.cleared = false; this.clearedVer = 0; this.cfgGen = 0;
    this.xfer = 0; this.mask = 0; this.xferV = 0; this.xferCrc = 0; this.xferLastMs = 0; this.xferTotal = 0; this.xferCount = 0; this.buf = Buffer.alloc(MAX_BLOB);
    this.haveCmd = false; this.lastCmdSeq = 0; this.lastCmd = 0; this.lastArg = 0; this.lastExpires = 0; this.lastCmdStatus = 0; this.poll = DEFAULT_POLL_SECONDS;
    this.pendCfgAck = false; this.pendCfgVer = 0; this.pendCfgStatus = 0; this.pendCmdAck = false; this.pendCmdSeq = 0; this.pendCmdStatus = 0; this.pendCmdTries = 0;
    this.awaitBase = false; this.statusAfterRej = false; this.awaitTick = 0;
    this.inRx = false;
    if (!store) { this.off = RADIO_OFF.STORE; return false; }
    let r = store.read(SR.BOOT_COUNTER);
    if (r.r !== 'OK' || !openRecord(r.buf, 4)) { this.off = RADIO_OFF.COUNTER; return false; }
    const prev = r.buf.readUInt32LE(0);
    if (prev === 0xffffffff) { this.off = RADIO_OFF.COUNTER; return false; }
    const w = Buffer.alloc(4); w.writeUInt32LE(prev + 1);
    if (!store.write(SR.BOOT_COUNTER, sealRecord(w))) { this.off = RADIO_OFF.COUNTER; return false; }
    r = store.read(SR.BOOT_COUNTER);
    if (r.r !== 'OK' || !openRecord(r.buf, 4) || r.buf.readUInt32LE(0) !== prev + 1) { this.off = RADIO_OFF.COUNTER; return false; }
    this.boot = prev + 1; this.txBoot = this.boot; this.counterLast = this.boot;
    r = store.read(SR.REPLAY_BASE);
    if (r.r !== 'OK' || !openRecord(r.buf, ReplayWindow.SERIAL_LEN) || !this.replay.deserialize(r.buf.subarray(0, ReplayWindow.SERIAL_LEN))) { this.replay.reset(); this.off = RADIO_OFF.STORE; return false; }
    r = store.read(SR.CMD_STATE);
    if (r.r !== 'OK' || !openRecord(r.buf, 14)) { this.off = RADIO_OFF.STORE; return false; }
    const b = r.buf;
    this.lastCmdSeq = b.readUInt32LE(0); this.lastCmd = b[4]; this.lastArg = b.readUInt16LE(5); this.lastExpires = b.readUInt32LE(7); this.lastCmdStatus = b[11];
    this.poll = b.readUInt16LE(12); this.haveCmd = this.lastCmdStatus !== NO_CMD_STATUS;
    if (this.poll < MIN_POLL_SECONDS) { this.off = RADIO_OFF.STORE; return false; }
    if (!this.loadConfig()) return false;
    this.awaitBase = this.hasCfg; // a fence from flash is not trusted until the base confirms it in this session (see qc_link.h)
    return true;
  }

  loadConfig() {
    const r = this.store.read(SR.CONFIG_ACTIVE);
    if (r.r === 'ERROR') { this.off = RADIO_OFF.STORE; return false; }
    if (r.r === 'NOT_FOUND') return true;
    const b = r.buf;
    if (b.length === CLEAR_REC_LEN && openRecord(b, 8) && b.subarray(0, 4).equals(CLEAR_MAGIC)) {
      const v = b.readUInt32LE(4);
      if (v !== 0) { this.cleared = true; this.clearedVer = v; }
      return true;
    }
    if (b.length < 4 + BLOB_FIXED || !openRecord(b, b.length - 4)) return true; // corrupt: no fence, radio stays on
    const p = parseConfigBlob(b.subarray(0, b.length - 4));
    if (p.status !== 'OK') return true;
    this.cfg = p.blob; this.hasCfg = true;
    return true;
  }

  // ---- accessors
  radioOk() { return this.off === RADIO_OFF.NONE; }
  bootId() { return this.boot; }
  txBootId() { return this.txBoot; }
  /** Also true after a successful init() that loaded a stored fence, until the base confirmed it (awaitingBaseConfirmation). */
  signalsInhibited() { return this.off !== RADIO_OFF.NONE || this.awaitBase; }
  awaitingBaseConfirmation() { return this.awaitBase; }
  setInRxWindow(v) { this.inRx = v; }
  appliedConfigVersion() { return this.hasCfg ? this.cfg.version : this.cleared ? this.clearedVer : 0; }
  configGeneration() { return this.cfgGen; }
  protectionAvailable(timeValid, utc) { return !this.signalsInhibited() && this.hasCfg && blobProtectionAvailable(this.cfg, timeValid, utc); }
  pollSeconds() { return this.poll; }
  receiving() { return this.xfer === 1; }
  pendingCmdAckPending() { return this.pendCmdAck; }
  fail(r) { if (this.off === RADIO_OFF.NONE) this.off = r; }

  // ---- persistence
  persistReplay(w) { return this.store.write(SR.REPLAY_BASE, sealRecord(w.serialize())); }
  persistCmd() {
    const t = Buffer.alloc(14);
    t.writeUInt32LE(this.lastCmdSeq, 0); t[4] = this.lastCmd; t.writeUInt16LE(this.lastArg, 5); t.writeUInt32LE(this.lastExpires, 7); t[11] = this.lastCmdStatus; t.writeUInt16LE(this.poll, 12);
    return this.store.write(SR.CMD_STATE, sealRecord(t));
  }
  persistConfig(blob) { return this.store.write(SR.CONFIG_ACTIVE, sealRecord(blob)); }
  persistCleared(v) {
    const p = Buffer.alloc(8); CLEAR_MAGIC.copy(p); p.writeUInt32LE(v, 4);
    const s = sealRecord(p);
    if (!this.store.write(SR.CONFIG_ACTIVE, s)) return false;
    const r = this.store.read(SR.CONFIG_ACTIVE);
    return r.r === 'OK' && r.buf.equals(s);
  }
  dropFence() { this.awaitBase = false; this.hasCfg = false; this.cfg = null; this.cfgGen++; }

  tick(nowMs) { if (this.xfer === 1 && ((nowMs - this.xferLastMs) >>> 0) >= XFER_TIMEOUT_MS) { this.xfer = 0; this.mask = 0; } }

  // ---- counters
  reserveCounter() {
    let r = this.store.read(SR.BOOT_COUNTER);
    if (r.r !== 'OK' || !openRecord(r.buf, 4)) { this.fail(RADIO_OFF.COUNTER); return null; }
    const prev = r.buf.readUInt32LE(0);
    if (prev !== this.counterLast) { this.fail(RADIO_OFF.COUNTER); return null; }
    if (prev === 0xffffffff) { this.fail(RADIO_OFF.SEQ_EXHAUSTED); return null; }
    const w = Buffer.alloc(4); w.writeUInt32LE(prev + 1);
    if (!this.store.write(SR.BOOT_COUNTER, sealRecord(w))) { this.fail(RADIO_OFF.COUNTER); return null; }
    r = this.store.read(SR.BOOT_COUNTER);
    if (r.r !== 'OK' || !openRecord(r.buf, 4) || r.buf.readUInt32LE(0) !== prev + 1) { this.fail(RADIO_OFF.COUNTER); return null; }
    this.counterLast = prev + 1;
    return prev + 1;
  }
  reserveSampleBootId() {
    if (this.off !== RADIO_OFF.NONE || !this.store) return null;
    return this.reserveCounter();
  }
  nextTx(type) {
    if (this.off !== RADIO_OFF.NONE) return null;
    if (this.seqNext > 0xffff) {
      const v = this.reserveCounter();
      if (v === null) return null;
      this.txBoot = v; this.seqNext = 0; // boot_ (session id) deliberately unchanged
    }
    const h = { version: 1, type, senderId: this.collarId, bootId: this.txBoot, txSeq: this.seqNext };
    this.seqNext++; // consumed before encryption: a failed seal or budget refusal after this point also burns it
    return h;
  }

  // ---- downlink
  onFrame(aead, frame, nowMs, timeValid, utc) {
    if (!this.radioOk()) return 'RADIO_OFF';
    this.tick(nowMs);
    if (!frame || frame.length > MAX_FRAME || frame.length < HEADER_LEN + 1 + MIC_LEN) return 'BAD_LENGTH';
    const h0 = decodeHeader(frame);
    if (!h0 || (h0.type === 0x15 && !this.caps.clear)) return 'BAD_HEADER'; // old firmware: unknown type, rejected without state change, no ack
    if (directionOf(h0.type) !== 1) return 'WRONG_DIRECTION';
    if (h0.senderId !== this.baseId) return 'WRONG_SENDER';
    const o = openFrame(aead, frame);
    if (o.result === 'BAD_MIC') return 'BAD_MIC';
    if (o.result !== 'OK') return 'BAD_LENGTH';
    const p = decodePayload(o.header.type, o.pt);
    if (!p) return 'BAD_PAYLOAD';
    const v = this.replay.check(o.header.bootId, o.header.txSeq);
    if (v !== 'ACCEPT' && v !== 'ACCEPT_NEW_BOOT') return 'REPLAY_REJECT';
    const nw = new ReplayWindow(); nw.deserialize(this.replay.serialize()); nw.commit(o.header.bootId, o.header.txSeq);
    if (!this.persistReplay(nw)) { this.fail(RADIO_OFF.STORE); return 'STORE_FAULT'; } // durable BEFORE acting
    this.replay = nw;
    return this.apply(p, nowMs, timeValid, utc);
  }
  apply(p, nowMs, timeValid, utc) {
    switch (p.type) {
      case 0x10: return this.onBegin(p, nowMs);
      case 0x11: return this.onFragment(p, nowMs);
      case 0x12: return this.onCommit(p);
      case 0x15: return this.onClear(p);
      case 0x20: return this.onCommand(p, timeValid, utc);
      default: return 'IGNORED';
    }
  }
  setCfgAck(v, st) { this.pendCfgAck = true; this.pendCfgVer = v; this.pendCfgStatus = st; if (st === CFG_STATUS.REJ_VERSION) this.statusAfterRej = true; }

  onBegin(b, nowMs) {
    const v = b.configVersion, av = this.appliedConfigVersion();
    if ((this.hasCfg || this.cleared) && v < av) { this.setCfgAck(v, CFG_STATUS.REJ_VERSION); return 'APPLIED'; }
    if ((this.hasCfg || this.cleared) && v === av) {
      if (this.hasCfg) this.awaitBase = false; // the base names exactly the fence we hold: reconciled
      this.setCfgAck(v, this.cleared ? CFG_STATUS.REJ_VERSION : CFG_STATUS.APPLIED); return 'APPLIED';
    }
    if (this.xfer === 1 && v < this.xferV) return 'IGNORED';
    if (!lengthsConsistent(b.totalBytes, b.fragmentCount)) {
      if (this.xfer === 1 && v === this.xferV) { this.xfer = 0; this.mask = 0; }
      this.setCfgAck(v, CFG_STATUS.REJ_LENGTH); return 'APPLIED';
    }
    if (this.xfer === 1 && v === this.xferV) {
      if (b.totalBytes === this.xferTotal && b.fragmentCount === this.xferCount && b.blobCrc === this.xferCrc) { this.xferLastMs = nowMs; return 'IGNORED'; }
      this.xfer = 0; this.mask = 0; this.setCfgAck(v, CFG_STATUS.REJ_LENGTH); return 'APPLIED';
    }
    this.xfer = 1; this.xferV = v; this.xferTotal = b.totalBytes; this.xferCount = b.fragmentCount; this.xferCrc = b.blobCrc;
    this.mask = 0; this.xferLastMs = nowMs; this.buf.fill(0);
    return 'APPLIED';
  }
  onFragment(f, nowMs) {
    if (this.xfer !== 1 || f.configVersion !== this.xferV || f.count !== this.xferCount || f.index >= this.xferCount) return 'IGNORED';
    if (f.data.length !== fragmentLen(this.xferTotal, f.index)) return 'IGNORED';
    const off = fragmentOffset(f.index);
    if (this.mask & (1 << f.index)) {
      if (this.buf.subarray(off, off + f.data.length).equals(f.data)) this.xferLastMs = nowMs; // identical duplicate: no-op
      return 'IGNORED';
    }
    f.data.copy(this.buf, off);
    this.mask |= 1 << f.index; this.xferLastMs = nowMs;
    return 'APPLIED';
  }
  onCommit(c) {
    const v = c.configVersion;
    if (this.hasCfg && v === this.cfg.version) { this.awaitBase = false; this.setCfgAck(v, CFG_STATUS.APPLIED); return 'APPLIED'; } // also the reconcile beacon
    if (this.xfer !== 1 || v !== this.xferV) return 'IGNORED';
    const full = (1 << this.xferCount) - 1;
    if ((this.mask & full) !== full) return 'IGNORED';
    let st = CFG_STATUS.APPLIED, blob = null;
    const bytes = Buffer.from(this.buf.subarray(0, this.xferTotal));
    if (crc32(bytes) !== this.xferCrc) st = CFG_STATUS.REJ_CRC;
    else {
      const p = parseConfigBlob(bytes);
      if (p.status === 'LENGTH') st = CFG_STATUS.REJ_LENGTH;
      else if (p.status !== 'OK') st = CFG_STATUS.REJ_GEOMETRY;
      else if (p.blob.version !== v) st = CFG_STATUS.REJ_VERSION;
      else blob = p.blob;
    }
    if (st !== CFG_STATUS.APPLIED) { this.xfer = 0; this.mask = 0; this.setCfgAck(v, st); return 'APPLIED'; }
    if (!this.persistConfig(bytes)) { this.fail(RADIO_OFF.STORE); return 'STORE_FAULT'; } // old config stays active in RAM
    this.cfg = blob; this.hasCfg = true; this.awaitBase = false; this.cleared = false; this.clearedVer = 0; this.cfgGen++;
    this.xfer = 0; this.mask = 0; this.buf.fill(0);
    this.setCfgAck(v, CFG_STATUS.APPLIED);
    return 'APPLIED';
  }
  onClear(c) {
    const v = c.configVersion;
    if (this.cleared && v === this.clearedVer) { this.setCfgAck(v, CFG_STATUS.APPLIED); return 'APPLIED'; }
    if ((this.hasCfg || this.cleared) && v <= this.appliedConfigVersion()) { this.setCfgAck(v, CFG_STATUS.REJ_VERSION); return 'APPLIED'; }
    if (!this.persistCleared(v)) { this.dropFence(); this.fail(RADIO_OFF.STORE); return 'STORE_FAULT'; }
    this.dropFence(); this.cleared = true; this.clearedVer = v;
    if (this.xfer === 1 && v >= this.xferV) { this.xfer = 0; this.mask = 0; this.buf.fill(0); }
    this.setCfgAck(v, CFG_STATUS.APPLIED);
    return 'APPLIED';
  }
  onCommand(c, timeValid, utc) {
    if (this.haveCmd && c.cmdSeq === this.lastCmdSeq) {
      if (c.command === this.lastCmd && c.argument === this.lastArg && c.expiresAt === this.lastExpires) {
        this.pendCmdAck = true; this.pendCmdSeq = c.cmdSeq; this.pendCmdStatus = this.lastCmdStatus; this.pendCmdTries = 0; // prior status, no new effect
        return 'APPLIED';
      }
      return 'IGNORED';
    }
    if (this.haveCmd && c.cmdSeq < this.lastCmdSeq) return 'IGNORED';
    let st, newPoll = this.poll;
    if (!timeValid || utc > c.expiresAt) st = CMD_STATUS.REJ_EXPIRED; // cannot prove it is fresh => reject
    else if (c.command !== CMD_SET_POLL_SECONDS) st = CMD_STATUS.REJ_UNKNOWN;
    else if (c.argument < MIN_POLL_SECONDS) st = CMD_STATUS.REJ_ARGUMENT;
    else { st = CMD_STATUS.APPLIED; newPoll = c.argument; }
    const old = { s: this.lastCmdSeq, c: this.lastCmd, st: this.lastCmdStatus, a: this.lastArg, p: this.poll, e: this.lastExpires, h: this.haveCmd };
    this.lastCmdSeq = c.cmdSeq; this.lastCmd = c.command; this.lastArg = c.argument; this.lastExpires = c.expiresAt; this.lastCmdStatus = st; this.poll = newPoll; this.haveCmd = true;
    if (!this.persistCmd()) { // persist first (at-most-once effect), then apply
      this.lastCmdSeq = old.s; this.lastCmd = old.c; this.lastArg = old.a; this.lastExpires = old.e; this.lastCmdStatus = old.st; this.poll = old.p; this.haveCmd = old.h;
      this.fail(RADIO_OFF.STORE); return 'STORE_FAULT';
    }
    this.pendCmdAck = true; this.pendCmdSeq = c.cmdSeq; this.pendCmdStatus = st; this.pendCmdTries = 0;
    return 'APPLIED';
  }

  /**
   * Builds the next uplink (qc::CollarLink::buildUplink). { frame: Buffer|null, kind: 'CONFIG_ACK'|'CMD_ACK'|'CONFIG_PROGRESS'|'TELEMETRY'|'STATUS'|'NONE' }.
   * Priority: CONFIG_ACK, CMD_ACK, CONFIG_PROGRESS (while RECEIVING), TELEMETRY (queued sample), STATUS.
   */
  buildUplink(aead, sample, wantStatus, nowMs, budget) {
    const none = { frame: null, kind: 'NONE' };
    if (!this.radioOk() || this.inRx) return none;
    this.tick(nowMs);
    let p, k;
    if (this.pendCfgAck) { k = 'CONFIG_ACK'; p = { type: 0x13, configVersion: this.pendCfgVer, status: this.pendCfgStatus }; }
    else if (this.pendCmdAck) { k = 'CMD_ACK'; p = { type: 0x02, cmdSeq: this.pendCmdSeq, status: this.pendCmdStatus, appliedConfigVersion: this.appliedConfigVersion() }; }
    else if (this.xfer === 1) { k = 'CONFIG_PROGRESS'; p = { type: 0x14, configVersion: this.xferV, mask: this.mask, state: PROG.RECEIVING }; }
    else if (this.statusAfterRej || (this.awaitBase && (this.awaitTick ^= 1))) { k = 'STATUS'; p = { type: 0x21, configVersion: this.appliedConfigVersion(), lastCmdSeq: this.haveCmd ? this.lastCmdSeq : 0 }; }
    else if (sample) { k = 'TELEMETRY'; p = { type: 0x01, ...sample }; }
    else if (wantStatus) { k = 'STATUS'; p = { type: 0x21, configVersion: this.appliedConfigVersion(), lastCmdSeq: this.haveCmd ? this.lastCmdSeq : 0 }; }
    else return none;
    const pt = encodePayload(p);
    if (!pt) return none;
    const air = airtimeUsForPlaintext(pt.length);
    if (budget && !budget.canTransmit(nowMs, air)) return none; // defer, never exceed the rolling budget
    const h = this.nextTx(p.type);
    if (!h) return none;
    const frame = sealFrame(aead, h, pt);
    if (!frame) return none;
    if (budget && !budget.record(nowMs, air)) return none;
    if (k === 'STATUS') this.statusAfterRej = false;
    if (k === 'CONFIG_ACK') this.pendCfgAck = false; // no ACK-of-ACK
    else if (k === 'CMD_ACK') { if (++this.pendCmdTries >= 2) this.pendCmdAck = false; } // max 2 attempts per operation
    return { frame, kind: k, airUs: air, header: h };
  }
}

// ---------------------------------------------------------------- the telemetry queue (qc::TelemetryQueue): 24 h, oldest first, sample identity kept
export const QUEUE_CAPACITY = 1440;
export const QUEUE_MAX_AGE_SEC = 86400;
export const BACKLOG_EVERY = 4; // every 4th live-due opportunity goes to the backlog (see TelemetryQueue.selectForUplink)
export class TelemetryQueue {
  init(sampleBootId) { this.bootId = sampleBootId; this.nextSeq = 0; this.e = []; this.dropped = 0; this.expired = 0; this.refused = 0; this.rollovers = 0; this.liveDue = false; this.liveStreak = 0; }
  push(t, nowMs) {
    this.expire(nowMs, false, 0);
    if (this.nextSeq > 0xffff) { this.refused++; return null; }
    const en = { t: { ...t, sampleBootId: this.bootId, sampleSeq: this.nextSeq++ }, enqMs: nowMs >>> 0 };
    if (this.e.length === QUEUE_CAPACITY) { this.e.shift(); this.dropped++; }
    this.e.push(en); this.liveDue = true;
    return en.t;
  }
  sampleIdExhausted() { return this.nextSeq > 0xffff; }
  rollover(id) { if (this.nextSeq <= 0xffff || id <= this.bootId) return false; this.bootId = id; this.nextSeq = 0; this.rollovers++; return true; }
  pushWithRollover(link, t, nowMs) {
    if (this.sampleIdExhausted()) {
      const id = link.reserveSampleBootId();
      if (id === null || !this.rollover(id)) { this.expire(nowMs, false, 0); this.refused++; return null; }
    }
    return this.push(t, nowMs);
  }
  expire(nowMs, utcValid, nowUtc) {
    while (this.e.length) {
      const o = this.e[0];
      let old = Math.floor(((nowMs - o.enqMs) >>> 0) / 1000) >= QUEUE_MAX_AGE_SEC;
      if (!old && utcValid && (o.t.flags & TF.TIME_VALID) && nowUtc >= o.t.fixTime && nowUtc - o.t.fixTime >= QUEUE_MAX_AGE_SEC) old = true;
      if (!old) break;
      this.e.shift(); this.expired++;
    }
    if (!this.e.length) this.liveDue = false;
  }
  peekOldest() { return this.e.length ? this.e[0].t : null; }
  popOldest() { if (!this.e.length) return false; this.e.shift(); if (!this.e.length) this.liveDue = false; return true; }
  peekNewest() { return this.e.length ? this.e[this.e.length - 1].t : null; }
  /**
   * WHICH sample one telemetry opportunity carries (qc::TelemetryQueue::selectForUplink; the rule is documented there):
   * 1. current state first: live due (a sample was pushed and not yet offered as the newest) -> the NEWEST sample;
   * 2. a spare opportunity (nothing live due) -> the OLDEST, the backlog drains oldest first;
   * 3. when live is due on every opportunity, every 4th one goes to the OLDEST unless `liveUrgent`; the skipped sample stays queued.
   */
  selectForUplink(liveUrgent = false) {
    if (!this.e.length) return null;
    if (this.e.length === 1 || !this.liveDue) return this.peekOldest();
    if (!liveUrgent && this.liveStreak + 1 >= BACKLOG_EVERY) return this.peekOldest();
    return this.peekNewest();
  }
  /** Removes the sample returned by selectForUplink() (the oldest or the newest entry) and updates the rule's state. */
  popSelected(picked) {
    if (!this.e.length || !picked) return false;
    if (picked === this.peekNewest()) { this.e.pop(); this.liveDue = false; this.liveStreak++; return true; }
    if (picked === this.peekOldest()) { this.e.shift(); this.liveStreak = 0; return true; }
    return false;
  }
  size() { return this.e.length; }
}

// ---------------------------------------------------------------- base-side decision rule (qc::baseNextAction)
export function newBaseTransfer(o = {}) {
  return { clear: false, version: 0, totalBytes: 0, fragmentCount: 0, blobCrc: 0, downlinks: 0, done: false, failed: false, rejected: false, rejectStatus: 0, ...o };
}
/** obs = { kind: 'OTHER'|'PROGRESS'|'CONFIG_ACK'|'STATUS', configVersion, mask, state, ackStatus }. Mutates t. -> { kind, fragIndex } */
export function baseNextAction(t, o) {
  const a = { kind: 'NONE', fragIndex: 0 };
  if (t.rejected) { a.kind = 'REJECTED'; return a; }
  if (t.done) { a.kind = 'DONE'; return a; }
  if (t.failed) { a.kind = 'FAILED'; return a; }
  if (o.kind === 'CONFIG_ACK' && o.configVersion === t.version && o.ackStatus !== CFG_STATUS.APPLIED) { t.rejected = true; t.rejectStatus = o.ackStatus; a.kind = 'REJECTED'; return a; }
  if ((o.kind === 'CONFIG_ACK' || o.kind === 'STATUS') && o.configVersion === t.version) { t.done = true; a.kind = 'DONE'; return a; }
  if (t.downlinks >= BASE_MAX_DOWNLINKS) { t.failed = true; a.kind = 'FAILED'; return a; }
  if (t.clear) { a.kind = 'CLEAR'; return a; }
  if (o.kind === 'PROGRESS' && o.configVersion === t.version && o.state === PROG.RECEIVING) {
    const full = (1 << t.fragmentCount) - 1;
    for (let i = 0; i < t.fragmentCount; i++) if (!(o.mask & (1 << i))) { a.kind = 'FRAGMENT'; a.fragIndex = i; return a; }
    if ((o.mask & full) === full) { a.kind = 'COMMIT'; return a; }
  }
  a.kind = 'BEGIN';
  return a;
}
/** Counts a downlink that was REALLY transmitted. baseNextAction only decides: an airtime refusal must not eat one of the 12 attempts. */
export function baseDownlinkSent(t) { if (t.downlinks < 255) t.downlinks++; }
/** The answer to a STATUS uplink when the base has no config step: the server's current config is a FENCE of exactly the version the collar reports (reboot reconciliation beacon, qc::baseWantsBeacon). */
export function baseWantsBeacon(o, serverVersion, serverIsClear) { return o.kind === 'STATUS' && serverVersion !== 0 && !serverIsClear && o.configVersion === serverVersion; }

// ---------------------------------------------------------------- the base's own sender identity (boot counter persisted before first TX, txSeq in RAM)
export class SenderCounters {
  static provision(store) { return store.write(SR.BOOT_COUNTER, sealRecord(Buffer.alloc(4))); }
  constructor(store, senderId) { this.store = store; this.senderId = senderId >>> 0; this.off = 0; this.seqNext = 0; this.boot = 0; }
  init() {
    this.off = 0; this.seqNext = 0;
    let r = this.store.read(SR.BOOT_COUNTER);
    if (r.r !== 'OK' || !openRecord(r.buf, 4) || r.buf.readUInt32LE(0) === 0xffffffff) { this.off = RADIO_OFF.COUNTER; return false; }
    const prev = r.buf.readUInt32LE(0);
    const w = Buffer.alloc(4); w.writeUInt32LE(prev + 1);
    if (!this.store.write(SR.BOOT_COUNTER, sealRecord(w))) { this.off = RADIO_OFF.COUNTER; return false; }
    r = this.store.read(SR.BOOT_COUNTER);
    if (r.r !== 'OK' || !openRecord(r.buf, 4) || r.buf.readUInt32LE(0) !== prev + 1) { this.off = RADIO_OFF.COUNTER; return false; }
    this.boot = prev + 1; this.last = this.boot;
    return true;
  }
  /** Fresh (bootId, txSeq); a new persisted counter value once txSeq is exhausted; null = radio off. */
  next() {
    if (this.off) return null;
    if (this.seqNext > 0xffff) {
      const r = this.store.read(SR.BOOT_COUNTER);
      if (r.r !== 'OK' || !openRecord(r.buf, 4) || r.buf.readUInt32LE(0) !== this.last) { this.off = RADIO_OFF.COUNTER; return null; }
      const w = Buffer.alloc(4); w.writeUInt32LE(this.last + 1);
      if (!this.store.write(SR.BOOT_COUNTER, sealRecord(w))) { this.off = RADIO_OFF.COUNTER; return null; }
      const b = this.store.read(SR.BOOT_COUNTER);
      if (b.r !== 'OK' || !openRecord(b.buf, 4) || b.buf.readUInt32LE(0) !== this.last + 1) { this.off = RADIO_OFF.COUNTER; return null; }
      this.last++; this.boot = this.last; this.seqNext = 0;
    }
    return { bootId: this.boot, txSeq: this.seqNext++ };
  }
}

// ---------------------------------------------------------------- the base radio
const REPLAY_KEY = (collarId) => 0x10000000 + collarId;
const CFG_RETRY_MS = 300_000; // "retries no earlier than the next normal cadence"
const CFG_REJECT_COOLDOWN_MS = 300_000; // a CRC / LENGTH rejection: no new transfer of that version before this has passed AND the server offered it again
const CFG_REJECT_MAX_RETRIES = 3; // fresh transfers after a CRC / LENGTH rejection, per version (one transfer costs ~6.4 s of base airtime)
const CFG_REJECT_RETRYABLE = new Set([CFG_STATUS.REJ_CRC, CFG_STATUS.REJ_LENGTH]); // GEOMETRY / VERSION are decisions of the collar: terminal until a new version
const REJ_VERSION_HOLD_MS = 180_000; // a REJECTED_VERSION outcome waits this long for the STATUS that names the collar's applied version

/**
 * Radio side of the base: authenticates uplinks, keeps per-collar replay windows, and answers EACH valid uplink with at most one
 * downlink (the RX1 window). There is no generic radio ack: the downlink is a COMMAND or one step of a config transfer, nothing else.
 * `http` is the HTTP side (hardware-emulator.mjs `Base`): its `cache` (pending command, config version), `cfg` (fetched blobs),
 * `receiveUl`, `addOutcome`, `fetchConfig`.
 */
export class BaseRadio {
  constructor({ baseId, store, clock, http, budget = new AirtimeBudget() }) {
    this.baseId = baseId >>> 0; this.store = store; this.clock = clock; this.http = http; this.budget = budget;
    this.collars = new Map(); this.counters = new SenderCounters(store, baseId);
    this.events = []; this.stats = { rx: 0, rejected: {}, downlinks: 0, budgetDeferred: 0, lost: 0 };
    this.faults = { flipFragmentBit: 0, wrongBlobCrc: 0 }; // base-side RAM corruption injection (tests)
    this.counters.init();
  }
  /** Reboot: a NEW boot id from the persisted counter; replay windows come back from the store. */
  reboot() {
    this.counters.init();
    this.budget.startAfterReboot(this.clock.now()); // the RAM ring is lost: all but 7 s is pre-charged, see AirtimeBudget
    for (const c of this.collars.values()) { c.replay = this.loadReplay(c.collarId); }
    return this.radioOk();
  }
  radioOk() { return this.counters.off === 0; }
  event(e) { this.events.push({ t: this.clock.now(), ...e }); }
  loadReplay(collarId) {
    const w = new ReplayWindow(); const r = this.store.read(REPLAY_KEY(collarId));
    if (r.r === 'OK' && openRecord(r.buf, ReplayWindow.SERIAL_LEN)) w.deserialize(r.buf.subarray(0, ReplayWindow.SERIAL_LEN));
    return w;
  }
  addCollar({ code, collarId }) {
    const c = { code, collarId: collarId >>> 0, aead: new CcmAead(testKey(collarId, this.baseId)), replay: this.loadReplay(collarId >>> 0), knownApplied: null, report: null, appliedKind: null, transfer: null, ackedCmd: new Set(), cmdSent: new Map(), outcomeKeys: new Set(), lastStatusSeq: null };
    this.collars.set(c.collarId, c);
    return c;
  }
  byCode(code) { for (const c of this.collars.values()) if (c.code === code) return c; return null; }
  reject(reason) { this.stats.rejected[reason] = (this.stats.rejected[reason] ?? 0) + 1; return { ok: false, reason, downlink: null }; }

  /** The command offered to this collar now, or null. Same fields on every retry. */
  offeredCommand(c) {
    const cmd = this.http.cache.get(c.code)?.command;
    if (!cmd || c.ackedCmd.has(cmd.seq)) return null;
    const commandByte = cmd.commandByte ?? (cmd.type === 'SET_POLL_SECONDS' ? CMD_SET_POLL_SECONDS : null);
    const expiresAt = Math.floor(Date.parse(cmd.expiresAt) / 1000);
    const p = { type: 0x20, cmdSeq: cmd.seq, command: commandByte, argument: cmd.argument ?? 0, expiresAt };
    if (commandByte === null || !encodePayload(p)) { this.event({ kind: 'command-unencodable', code: c.code, seq: cmd.seq }); return null; }
    if (Math.floor(this.clock.now() / 1000) > expiresAt) { this.event({ kind: 'command-expired-at-base', code: c.code, seq: cmd.seq }); return null; }
    return p;
  }

  /**
   * The last authenticated report of the collar's applied version, ordered by the radio frame (txBootId, txSeq). It may go DOWN: a collar
   * that rebooted with a lost CONFIG_ACTIVE reports 0 while the base used to keep 1 (Math.max hid that). An older or equal frame never moves it.
   */
  noteReport(c, id, version) {
    if (c.report && (id.boot < c.report.boot || (id.boot === c.report.boot && id.seq <= c.report.seq))) return false;
    c.report = { boot: id.boot, seq: id.seq, version };
    c.knownApplied = version;
    for (const o of this.http.outcomes) { // a REJECTED_VERSION outcome still waiting: it now learns the applied version and the frame that said so
      if (o.code === c.code && o.kind === 'cfg' && o.ackCfgStatus === CFG_STATUS.REJ_VERSION && version >= o.ackCfg) { o.cfgVersion = version; o.bootId = id.boot; o.txSeq = id.seq; delete o.holdUntil; }
    }
    return true;
  }
  /** fence (false) / clear (true) of the applied version when the base knows it from its own confirmed transfer, else undefined */
  appliedIsClear(c) { return c.appliedKind && c.appliedKind.version === c.knownApplied ? c.appliedKind.clear : undefined; }
  /** The collar holds the server's version but as the OTHER kind (fence vs clear): never shown as synced. */
  configMismatch(c) {
    const cache = this.http.cache.get(c.code);
    return !!cache?.cfgVersion && cache.cfgVersion === c.knownApplied && this.appliedIsClear(c) !== undefined && this.appliedIsClear(c) !== (cache.clear === true);
  }

  pendingConfig(c) {
    const cache = this.http.cache.get(c.code);
    const v = cache?.cfgVersion;
    if (!v) return null;
    const clear = cache.clear === true, applied = c.knownApplied ?? 0;
    if (v > applied) return { version: v, clear };
    if (v === applied && this.configMismatch(c)) return { version: v, clear, mismatch: true };
    return null;
  }

  /** The transfer record for the pending config, created when its blob is available (fetched earlier over HTTP). */
  transferFor(c, pend, now) {
    let t = c.transfer;
    const same = t && t.version === pend.version && t.clear === pend.clear;
    // item 6: CRC / LENGTH rejections are not terminal for ever. A new offer from the server after the cooldown starts a FRESH transfer
    // (bounded: CFG_REJECT_MAX_RETRIES); GEOMETRY / VERSION stay terminal until a new version.
    const offered = this.http.cache.get(c.code)?.offeredAt ?? 0;
    const retry = same && t.rejected && CFG_REJECT_RETRYABLE.has(t.rejectStatus) && (t.retries ?? 0) < CFG_REJECT_MAX_RETRIES &&
      now >= t.rejectedAt + CFG_REJECT_COOLDOWN_MS && offered >= t.rejectedAt + CFG_REJECT_COOLDOWN_MS;
    if (same && !retry && !(t.failed && now >= t.retryAt)) return t;
    const retries = retry ? (t.retries ?? 0) + 1 : 0;
    if (pend.clear) { c.transfer = newBaseTransfer({ clear: true, version: pend.version, retries }); if (retry) this.event({ kind: 'transfer-retry', code: c.code, version: pend.version }); return c.transfer; }
    const cfg = this.http.cfg.get(c.code);
    if (!cfg || cfg.version !== pend.version || cfg.bytes.length > MAX_BLOB || cfg.bytes.length < BLOB_FIXED) return same ? t : null;
    c.transfer = newBaseTransfer({ version: pend.version, totalBytes: cfg.bytes.length, fragmentCount: fragmentCountFor(cfg.bytes.length), blobCrc: crc32(cfg.bytes), bytes: cfg.bytes, retries });
    if ((t && t.failed) || retry) this.event({ kind: 'transfer-retry', code: c.code, version: pend.version });
    return c.transfer;
  }

  /** Downlink payload for the config step, or null. */
  configStep(c, obs, now) {
    const pend = this.pendingConfig(c);
    const t = pend ? this.transferFor(c, pend, now) : null;
    if (!t) return { payload: null, terminal: null, transfer: null };
    // equal version, other kind (fence vs clear): only the collar's own answer may end it, a STATUS naming the same number is not "done"
    const o2 = pend.mismatch && obs.kind !== 'CONFIG_ACK' ? { ...obs, kind: 'OTHER' } : obs;
    const a = baseNextAction(t, o2);
    if (a.kind === 'FAILED' && t.retryAt === undefined) { t.retryAt = now + CFG_RETRY_MS; this.event({ kind: 'transfer-failed', code: c.code, version: t.version }); }
    if (a.kind === 'REJECTED' && !t.reported) { t.reported = true; t.rejectedAt = now; this.event({ kind: 'transfer-rejected', code: c.code, version: t.version, status: t.rejectStatus }); }
    const v = t.version;
    switch (a.kind) {
      case 'BEGIN': return { transfer: t, payload: { type: 0x10, configVersion: v, totalBytes: t.totalBytes, fragmentCount: t.fragmentCount, blobCrc: this.faults.wrongBlobCrc > 0 ? (this.faults.wrongBlobCrc--, (t.blobCrc ^ 1) >>> 0) : t.blobCrc } };
      case 'FRAGMENT': {
        const off = fragmentOffset(a.fragIndex);
        const data = Buffer.from(t.bytes.subarray(off, off + fragmentLen(t.totalBytes, a.fragIndex)));
        if (this.faults.flipFragmentBit > 0) { this.faults.flipFragmentBit--; data[0] ^= 0x01; }
        return { transfer: t, payload: { type: 0x11, configVersion: v, index: a.fragIndex, count: t.fragmentCount, data } };
      }
      case 'COMMIT': return { transfer: t, payload: { type: 0x12, configVersion: v } };
      case 'CLEAR': return { transfer: t, payload: { type: 0x15, configVersion: v } };
      default: return { payload: null, terminal: a.kind, transfer: t };
    }
  }

  seal(c, payload) {
    const pt = encodePayload(payload);
    if (!pt) { this.event({ kind: 'encode-refused', type: payload.type }); return null; }
    const air = airtimeUsForPlaintext(pt.length);
    const nowMs = this.clock.now();
    if (!this.budget.canTransmit(nowMs, air)) { this.stats.budgetDeferred++; this.event({ kind: 'budget-deferred', code: c.code, type: payload.type }); return null; }
    const id = this.counters.next();
    if (!id) return null;
    const frame = sealFrame(c.aead, { version: 1, type: payload.type, senderId: this.baseId, bootId: id.bootId, txSeq: id.txSeq }, pt);
    if (!frame) return null;
    this.budget.record(nowMs, air); // charged to the base even when the frame is lost on the air
    this.stats.downlinks++;
    return { frame, airUs: air, type: payload.type };
  }

  /**
   * One uplink frame arrived. Synchronous: the downlink is decided from what the base already knows (its HTTP answers come later, over 4G).
   * -> { ok, reason?, header, payload, downlink: {frame, airUs, type}|null, post: async () => void }
   */
  onUplink(frame, { rssi = -90, snr = 5 } = {}) {
    if (!this.radioOk()) return this.reject('RADIO_OFF');
    if (this.http.silent) return this.reject('BASE_DOWN'); // power or router gone: nothing is received
    const h0 = decodeHeader(frame);
    if (!h0) return this.reject('BAD_HEADER');
    if (directionOf(h0.type) !== 0) return this.reject('WRONG_DIRECTION');
    const c = this.collars.get(h0.senderId);
    if (!c) return this.reject('UNKNOWN_SENDER');
    const o = openFrame(c.aead, frame);
    if (o.result !== 'OK') return this.reject(o.result);
    const p = decodePayload(o.header.type, o.pt);
    if (!p) return this.reject('BAD_PAYLOAD');
    const verdict = c.replay.check(o.header.bootId, o.header.txSeq);
    if (verdict !== 'ACCEPT' && verdict !== 'ACCEPT_NEW_BOOT') return this.reject(verdict);
    const nw = new ReplayWindow(); nw.deserialize(c.replay.serialize()); nw.commit(o.header.bootId, o.header.txSeq);
    if (!this.store.write(REPLAY_KEY(c.collarId), sealRecord(nw.serialize()))) { this.counters.off = RADIO_OFF.STORE; return this.reject('STORE_FAULT'); }
    c.replay = nw;
    this.stats.rx++;
    const now = this.clock.now();
    const id = { boot: o.header.bootId, seq: o.header.txSeq };
    const obs = { kind: 'OTHER', configVersion: 0, mask: 0, state: 0, ackStatus: 0 };
    let pkt = null;
    switch (p.type) {
      case MSG.TELEMETRY: {
        const fixValid = (p.flags & TF.FIX_VALID) !== 0, timeValid = (p.flags & TF.TIME_VALID) !== 0;
        pkt = { code: c.code, seq: p.sampleSeq, bootId: p.sampleBootId, ...(!timeValid && { timeValid: false }), ...(fixValid && { latitude: p.lat / 1e7, longitude: p.lon / 1e7, accuracy: p.accuracyM === 65535 ? undefined : p.accuracyM }), ...(c.knownApplied !== null && !this.configMismatch(c) && { cfgVersion: c.knownApplied }), ...(timeValid && { sampleTimeMs: p.fixTime * 1000 }) };
        break;
      }
      case MSG.CMD_ACK:
        this.noteReport(c, id, p.appliedConfigVersion);
        c.ackedCmd.add(p.cmdSeq);
        this.outcome(c, `c:${c.code}:${p.cmdSeq}:${p.status}`, { code: c.code, kind: 'cmd', ackCmd: p.cmdSeq, ackCmdStatus: p.status, cfgVersion: p.appliedConfigVersion }, id);
        break;
      case MSG.CONFIG_ACK:
        obs.kind = 'CONFIG_ACK'; obs.configVersion = p.configVersion; obs.ackStatus = p.status;
        if (p.status === CFG_STATUS.APPLIED) {
          this.noteReport(c, id, p.configVersion);
          const cache = this.http.cache.get(c.code);
          const isClear = c.transfer && c.transfer.version === p.configVersion ? c.transfer.clear : cache?.cfgVersion === p.configVersion ? cache.clear === true : undefined;
          c.appliedKind = isClear === undefined ? null : { version: p.configVersion, clear: isClear };
        }
        this.outcome(c, `g:${c.code}:${p.configVersion}:${p.status}:${c.transfer?.version === p.configVersion ? c.transfer.retries ?? 0 : 0}`, {
          code: c.code, kind: 'cfg', ackCfg: p.configVersion, ackCfgStatus: p.status,
          ...(p.status === CFG_STATUS.APPLIED && { cfgVersion: p.configVersion }),
          // REJECTED_VERSION: the collar holds a HIGHER version; forward what STATUS / IDLE progress told us so the server can resync
          ...(p.status === CFG_STATUS.REJ_VERSION && (c.knownApplied ?? 0) >= p.configVersion && { cfgVersion: c.knownApplied }),
          ...(p.status === CFG_STATUS.REJ_VERSION && (c.knownApplied ?? 0) < p.configVersion && { holdUntil: now + REJ_VERSION_HOLD_MS }),
        }, id);
        break;
      case MSG.CONFIG_PROGRESS:
        obs.kind = 'PROGRESS'; obs.configVersion = p.configVersion; obs.mask = p.mask; obs.state = p.state;
        if (p.state === PROG.IDLE) this.noteReport(c, id, p.configVersion); // IDLE reports the applied version
        break;
      case MSG.STATUS:
        obs.kind = 'STATUS'; obs.configVersion = p.configVersion;
        this.noteReport(c, id, p.configVersion);
        break;
      default: break;
    }
    // ---- the RX1 decision: at most one downlink
    const cmd = this.offeredCommand(c);
    const pend = this.pendingConfig(c);
    const midTransfer = obs.kind === 'PROGRESS' && pend && obs.configVersion === pend.version && obs.state === PROG.RECEIVING;
    const ends = (obs.kind === 'CONFIG_ACK' || obs.kind === 'STATUS') && c.transfer && obs.configVersion === c.transfer.version;
    let payload = null, step = null;
    if (cmd && !midTransfer) {
      if (ends) this.configStep(c, obs, now); // terminal bookkeeping only: it never emits a downlink for an ACK of the same version
      payload = cmd;
    } else { step = this.configStep(c, obs, now); payload = step.payload; }
    if (!payload && !pend) { // reboot reconciliation: the server's current config is a fence of exactly the version the collar reports
      const cache = this.http.cache.get(c.code);
      if (baseWantsBeacon(obs, cache?.cfgVersion ?? 0, cache?.clear === true)) payload = { type: 0x12, configVersion: obs.configVersion };
    }
    const down = payload ? this.seal(c, payload) : null;
    if (down) { c.lastDown = { type: payload.type, at: now }; if (step?.transfer && payload === step.payload) baseDownlinkSent(step.transfer); } // only a TRANSMITTED downlink counts
    const post = async () => {
      if (pkt) await this.http.receiveUl(pkt, rssi, snr);
      await this.prefetch();
    };
    return { ok: true, header: o.header, payload: p, downlink: down, post };
  }

  outcome(c, key, o, id) {
    if (c.outcomeKeys.has(key)) return;
    c.outcomeKeys.add(key);
    this.http.addOutcome({ key, ...o, ...(id && { bootId: id.boot, txSeq: id.seq }) }); // the radio frame that carried it
  }

  /** Fetch the blob of every collar whose config is pending (HTTP happens between radio events, never inside an RX window). */
  async prefetch() {
    for (const c of this.collars.values()) {
      const pend = this.pendingConfig(c);
      if (!pend || pend.clear) continue;
      if (this.http.cfg.get(c.code)?.version === pend.version) continue;
      try { await this.http.fetchConfig(c.code); } catch (e) { this.event({ kind: 'config-fetch-failed', code: c.code, error: String(e.message ?? e) }); }
    }
  }
}

export { airtimeUs, FRAG_DATA, u32 };
