// LoRa P2P v1 codec, a line-by-line port of esp/core/qc_lora.* (+ qc_aead.h nonce, qc_crc32, the Geofence::load validity rules).
// Contract: docs/architecture/lora-protocol.md. Little-endian everywhere. Node 22 built-ins only.
// Status: emulator code, not tested on hardware. AES-128-CCM comes from node:crypto; the keys below are fixed TEST keys.
import { createCipheriv, createDecipheriv, createHash } from 'node:crypto';

export const PROTO_VERSION = 1;
export const HEADER_LEN = 12;
export const MAX_FRAME = 255;
export const FRAG_DATA = 229;
export const MAX_FRAGMENTS = 3;
export const BLOB_FIXED = 12;
export const MAX_VERTICES = 64;
export const MIN_VERTICES = 3;
export const MAX_BLOB = BLOB_FIXED + 8 * MAX_VERTICES; // 524
export const MIC_LEN = 8;
export const NONCE_LEN = 13;

export const MSG = Object.freeze({
  TELEMETRY: 0x01, CMD_ACK: 0x02, CONFIG_BEGIN: 0x10, CONFIG_FRAGMENT: 0x11, CONFIG_COMMIT: 0x12,
  CONFIG_ACK: 0x13, CONFIG_PROGRESS: 0x14, CONFIG_CLEAR: 0x15, COMMAND: 0x20, STATUS: 0x21,
});
export const MSG_NAME = Object.fromEntries(Object.entries(MSG).map(([k, v]) => [v, k]));
export const CMD_STATUS = Object.freeze({ APPLIED: 0, REJ_ARGUMENT: 1, REJ_UNKNOWN: 2, REJ_EXPIRED: 3 });
export const CFG_STATUS = Object.freeze({ APPLIED: 0, REJ_CRC: 1, REJ_LENGTH: 2, REJ_GEOMETRY: 3, REJ_VERSION: 4 });
export const CMD_SET_POLL_SECONDS = 1;
export const PROG = Object.freeze({ IDLE: 0, RECEIVING: 1 });
export const POLICY_SIGNALS_ENABLED = 1;
export const POLICY_MANUAL_MODE = 2;
export const TF = Object.freeze({ FIX_VALID: 1, TIME_VALID: 2, LOW_BATT: 4, PROTECTION_WEAK: 0x08, SIGNALLED: 0x10 });

// ---------------------------------------------------------------- little helpers
export const u32 = (v) => Number.isInteger(v) && v >= 0 && v <= 0xffffffff;
export const u16 = (v) => Number.isInteger(v) && v >= 0 && v <= 0xffff;
export const u8 = (v) => Number.isInteger(v) && v >= 0 && v <= 0xff;
export const i32 = (v) => Number.isInteger(v) && v >= -0x80000000 && v <= 0x7fffffff;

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

/** 0 collar->base, 1 base->collar, 0xFF unknown type (qc::directionOf). */
export function directionOf(type) {
  switch (type) {
    case 0x01: case 0x02: case 0x13: case 0x14: case 0x21: return 0;
    case 0x10: case 0x11: case 0x12: case 0x15: case 0x20: return 1;
    default: return 0xff;
  }
}

// ---------------------------------------------------------------- header
export function encodeHeader(h) {
  const o = Buffer.alloc(HEADER_LEN);
  o[0] = h.version ?? PROTO_VERSION; o[1] = h.type;
  o.writeUInt32LE(h.senderId >>> 0, 2); o.writeUInt32LE(h.bootId >>> 0, 6); o.writeUInt16LE(h.txSeq & 0xffff, 10);
  return o;
}
/** version == 1 and a known type only; null otherwise (qc::decodeHeader). */
export function decodeHeader(buf) {
  if (!buf || buf.length < HEADER_LEN || buf[0] !== PROTO_VERSION || directionOf(buf[1]) === 0xff) return null;
  return { version: buf[0], type: buf[1], senderId: buf.readUInt32LE(2), bootId: buf.readUInt32LE(6), txSeq: buf.readUInt16LE(10) };
}

// ---------------------------------------------------------------- payloads (strict, same verdicts as qc::decodePayload / encodePayload)
/** Strict decode of the plaintext of a frame of `type`; null on any malformed / out-of-range content. */
export function decodePayload(type, b) {
  if (!b) return null;
  const len = b.length;
  switch (type) {
    case 0x01: {
      if (len !== 23) return null;
      const p = { type, sampleBootId: b.readUInt32LE(0), sampleSeq: b.readUInt16LE(4), fixTime: b.readUInt32LE(6), lat: b.readInt32LE(10), lon: b.readInt32LE(14), accuracyM: b.readUInt16LE(18), batteryMv: b.readUInt16LE(20), flags: b[22] };
      if (p.flags & 0xe0) return null;
      if (p.lat < -900000000 || p.lat > 900000000 || p.lon < -1800000000 || p.lon > 1800000000) return null;
      return p;
    }
    case 0x02: {
      if (len !== 9) return null;
      const p = { type, cmdSeq: b.readUInt32LE(0), status: b[4], appliedConfigVersion: b.readUInt32LE(5) };
      return p.status > CMD_STATUS.REJ_EXPIRED ? null : p;
    }
    case 0x10: {
      if (len !== 12) return null;
      if (b[7] !== 0) return null;
      return { type, configVersion: b.readUInt32LE(0), totalBytes: b.readUInt16LE(4), fragmentCount: b[6], blobCrc: b.readUInt32LE(8) };
    }
    case 0x11: {
      if (len < 7 || len > 6 + FRAG_DATA) return null;
      const p = { type, configVersion: b.readUInt32LE(0), index: b[4], count: b[5], data: Buffer.from(b.subarray(6)) };
      if (p.count < 1 || p.count > MAX_FRAGMENTS || p.index >= p.count) return null;
      return p;
    }
    case 0x12: return len === 4 ? { type, configVersion: b.readUInt32LE(0) } : null;
    case 0x13: {
      if (len !== 5) return null;
      const p = { type, configVersion: b.readUInt32LE(0), status: b[4] };
      return p.status > CFG_STATUS.REJ_VERSION ? null : p;
    }
    case 0x14: {
      if (len !== 6) return null;
      const p = { type, configVersion: b.readUInt32LE(0), mask: b[4], state: b[5] };
      return (p.mask & 0xf8) || p.state > PROG.RECEIVING ? null : p;
    }
    case 0x15: {
      if (len !== 4) return null;
      const p = { type, configVersion: b.readUInt32LE(0) };
      return p.configVersion === 0 ? null : p; // version 0 is invalid
    }
    case 0x20: {
      if (len !== 11) return null;
      return { type, cmdSeq: b.readUInt32LE(0), command: b[4], argument: b.readUInt16LE(5), expiresAt: b.readUInt32LE(7) };
    }
    case 0x21: return len === 8 ? { type, configVersion: b.readUInt32LE(0), lastCmdSeq: b.readUInt32LE(4) } : null;
    default: return null;
  }
}

/** Encode (+validate by decoding the result back, like qc::encodePayload). Returns the plaintext Buffer, null on invalid input. */
export function encodePayload(p) {
  let t;
  try {
    switch (p.type) {
      case 0x01:
        if (!u32(p.sampleBootId) || !u16(p.sampleSeq) || !u32(p.fixTime) || !i32(p.lat) || !i32(p.lon) || !u16(p.accuracyM) || !u16(p.batteryMv) || !u8(p.flags)) return null;
        t = Buffer.alloc(23); t.writeUInt32LE(p.sampleBootId, 0); t.writeUInt16LE(p.sampleSeq, 4); t.writeUInt32LE(p.fixTime, 6);
        t.writeInt32LE(p.lat, 10); t.writeInt32LE(p.lon, 14); t.writeUInt16LE(p.accuracyM, 18); t.writeUInt16LE(p.batteryMv, 20); t[22] = p.flags; break;
      case 0x02:
        if (!u32(p.cmdSeq) || !u8(p.status) || !u32(p.appliedConfigVersion)) return null;
        t = Buffer.alloc(9); t.writeUInt32LE(p.cmdSeq, 0); t[4] = p.status; t.writeUInt32LE(p.appliedConfigVersion, 5); break;
      case 0x10:
        if (!u32(p.configVersion) || !u16(p.totalBytes) || !u8(p.fragmentCount) || !u32(p.blobCrc)) return null;
        t = Buffer.alloc(12); t.writeUInt32LE(p.configVersion, 0); t.writeUInt16LE(p.totalBytes, 4); t[6] = p.fragmentCount; t[7] = 0; t.writeUInt32LE(p.blobCrc, 8); break;
      case 0x11:
        if (!u32(p.configVersion) || !u8(p.index) || !u8(p.count) || !Buffer.isBuffer(p.data) || p.data.length > FRAG_DATA) return null;
        t = Buffer.alloc(6 + p.data.length); t.writeUInt32LE(p.configVersion, 0); t[4] = p.index; t[5] = p.count; p.data.copy(t, 6); break;
      case 0x12: case 0x15:
        if (!u32(p.configVersion)) return null;
        t = Buffer.alloc(4); t.writeUInt32LE(p.configVersion, 0); break;
      case 0x13:
        if (!u32(p.configVersion) || !u8(p.status)) return null;
        t = Buffer.alloc(5); t.writeUInt32LE(p.configVersion, 0); t[4] = p.status; break;
      case 0x14:
        if (!u32(p.configVersion) || !u8(p.mask) || !u8(p.state)) return null;
        t = Buffer.alloc(6); t.writeUInt32LE(p.configVersion, 0); t[4] = p.mask; t[5] = p.state; break;
      case 0x20:
        if (!u32(p.cmdSeq) || !u8(p.command) || !u16(p.argument) || !u32(p.expiresAt)) return null;
        t = Buffer.alloc(11); t.writeUInt32LE(p.cmdSeq, 0); t[4] = p.command; t.writeUInt16LE(p.argument, 5); t.writeUInt32LE(p.expiresAt, 7); break;
      case 0x21:
        if (!u32(p.configVersion) || !u32(p.lastCmdSeq)) return null;
        t = Buffer.alloc(8); t.writeUInt32LE(p.configVersion, 0); t.writeUInt32LE(p.lastCmdSeq, 4); break;
      default: return null;
    }
  } catch { return null; }
  return decodePayload(p.type, t) ? t : null;
}

// ---------------------------------------------------------------- AES-128-CCM (nonce 13, AAD = 12 header bytes, MIC 8)
export function buildNonce(senderId, bootId, txSeq, direction) {
  const n = Buffer.alloc(NONCE_LEN);
  n.writeUInt32LE(senderId >>> 0, 0); n.writeUInt32LE(bootId >>> 0, 4); n.writeUInt16LE(txSeq & 0xffff, 8); n[10] = direction;
  return n; // bytes 11, 12 stay 0
}

/** Fixed TEST key of one collar/base pair (unique per pair, deterministic). NOT a secret: never use outside the emulator. */
export function testKey(collarId, baseId) {
  return createHash('sha256').update(`qamqor-emulator-TEST-ONLY-key|collar=${collarId >>> 0}|base=${baseId >>> 0}`).digest().subarray(0, 16);
}

export class CcmAead {
  constructor(key) { if (!Buffer.isBuffer(key) || key.length !== 16) throw new Error('AES-128 key must be 16 bytes'); this.key = key; }
  seal(nonce, aad, pt) {
    const c = createCipheriv('aes-128-ccm', this.key, nonce, { authTagLength: MIC_LEN });
    c.setAAD(aad, { plaintextLength: pt.length });
    const ct = Buffer.concat([c.update(pt), c.final()]);
    return { ct, tag: c.getAuthTag() };
  }
  /** plaintext Buffer, or null when the MIC does not verify. */
  open(nonce, aad, ct, tag) {
    try {
      const d = createDecipheriv('aes-128-ccm', this.key, nonce, { authTagLength: MIC_LEN });
      d.setAuthTag(tag);
      d.setAAD(aad, { plaintextLength: ct.length });
      const pt = d.update(ct);
      d.final();
      return pt;
    } catch { return null; }
  }
}

/** header is AAD, payload encrypted, MIC 8. null on invalid input (qc::sealFrame). */
export function sealFrame(aead, h, pt) {
  const dir = directionOf(h.type);
  if (dir === 0xff || (h.version ?? PROTO_VERSION) !== PROTO_VERSION || !pt) return null;
  const total = HEADER_LEN + pt.length + MIC_LEN;
  if (pt.length === 0 || total > MAX_FRAME) return null;
  if (!u32(h.senderId) || !u32(h.bootId) || !u16(h.txSeq)) return null;
  const hdr = encodeHeader(h);
  const { ct, tag } = aead.seal(buildNonce(h.senderId, h.bootId, h.txSeq, dir), hdr, pt);
  return Buffer.concat([hdr, ct, tag]);
}

/** { result: 'OK'|'BAD_LENGTH'|'BAD_HEADER'|'BAD_MIC', header?, pt? } (qc::openFrame). */
export function openFrame(aead, f) {
  if (!f || f.length < HEADER_LEN + 1 + MIC_LEN || f.length > MAX_FRAME) return { result: 'BAD_LENGTH' };
  const h = decodeHeader(f);
  if (!h) return { result: 'BAD_HEADER' };
  const n = f.length - HEADER_LEN - MIC_LEN;
  const pt = aead.open(buildNonce(h.senderId, h.bootId, h.txSeq, directionOf(h.type)), f.subarray(0, HEADER_LEN), f.subarray(HEADER_LEN, HEADER_LEN + n), f.subarray(HEADER_LEN + n));
  return pt ? { result: 'OK', header: h, pt } : { result: 'BAD_MIC' };
}

// ---------------------------------------------------------------- geometry validity (qc::Geofence::load)
const MAX_EXTENT_E7 = 5000000;
const crossI = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
const onSeg = (ax, ay, bx, by, px, py) => Math.min(ax, bx) <= px && px <= Math.max(ax, bx) && Math.min(ay, by) <= py && py <= Math.max(ay, by);
const sgn = (v) => (v > 0 ? 1 : v < 0 ? -1 : 0);

/** Open ring {lat, lon}[] in E7. Same verdict as the C++ Geofence::load (exact integer arithmetic: |values| < 2^53). */
export function geofenceValid(v) {
  const n = v.length;
  if (n < MIN_VERTICES || n > MAX_VERTICES) return false;
  let minLat = v[0].lat, maxLat = v[0].lat, minLon = v[0].lon, maxLon = v[0].lon;
  for (const p of v) {
    if (p.lat < -900000000 || p.lat > 900000000 || p.lon < -1800000000 || p.lon > 1800000000) return false;
    minLat = Math.min(minLat, p.lat); maxLat = Math.max(maxLat, p.lat); minLon = Math.min(minLon, p.lon); maxLon = Math.max(maxLon, p.lon);
  }
  if (maxLat - minLat > 2 * MAX_EXTENT_E7 || maxLon - minLon > 2 * MAX_EXTENT_E7) return false;
  const aLat = Math.trunc((minLat + maxLat) / 2), aLon = Math.trunc((minLon + maxLon) / 2);
  if (aLat < -850000000 || aLat > 850000000) return false;
  const lx = v.map((p) => p.lon - aLon), ly = v.map((p) => p.lat - aLat);
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (lx[i] === lx[j] && ly[i] === ly[j]) return false;
  let area2 = 0;
  for (let i = 0; i < n; i++) { const k = (i + 1) % n; area2 += lx[i] * ly[k] - lx[k] * ly[i]; }
  if (area2 === 0) return false;
  for (let i = 0; i < n; i++) {
    const i2 = (i + 1) % n;
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      const j2 = (j + 1) % n;
      const d1 = crossI(lx[i], ly[i], lx[i2], ly[i2], lx[j], ly[j]);
      const d2 = crossI(lx[i], ly[i], lx[i2], ly[i2], lx[j2], ly[j2]);
      const d3 = crossI(lx[j], ly[j], lx[j2], ly[j2], lx[i], ly[i]);
      const d4 = crossI(lx[j], ly[j], lx[j2], ly[j2], lx[i2], ly[i2]);
      if (sgn(d1) * sgn(d2) < 0 && sgn(d3) * sgn(d4) < 0) return false;
      if ((d1 === 0 && onSeg(lx[i], ly[i], lx[i2], ly[i2], lx[j], ly[j])) || (d2 === 0 && onSeg(lx[i], ly[i], lx[i2], ly[i2], lx[j2], ly[j2])) ||
          (d3 === 0 && onSeg(lx[j], ly[j], lx[j2], ly[j2], lx[i], ly[i])) || (d4 === 0 && onSeg(lx[j], ly[j], lx[j2], ly[j2], lx[i2], ly[i2]))) return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------- config blob
/** blob = { version, vertices: [{lat, lon}], boundaryMarginM, validUntil, policyFlags }; null on invalid (qc::buildConfigBlob). */
export function buildConfigBlob(b) {
  const n = b.vertices?.length ?? 0;
  if (n < MIN_VERTICES || n > MAX_VERTICES || ((b.policyFlags ?? 0) & 0xfc)) return null;
  if (!u32(b.version) || !u16(b.boundaryMarginM ?? 0) || !u32(b.validUntil ?? 0)) return null;
  const o = Buffer.alloc(BLOB_FIXED + 8 * n);
  o.writeUInt32LE(b.version, 0); o[4] = n;
  for (let i = 0; i < n; i++) {
    if (!i32(b.vertices[i].lat) || !i32(b.vertices[i].lon)) return null;
    o.writeInt32LE(b.vertices[i].lat, 5 + 8 * i); o.writeInt32LE(b.vertices[i].lon, 9 + 8 * i);
  }
  const t = 5 + 8 * n;
  o.writeUInt16LE(b.boundaryMarginM ?? 0, t); o.writeUInt32LE(b.validUntil ?? 0, t + 2); o[t + 6] = b.policyFlags ?? 0;
  return o;
}

/** { status: 'OK'|'LENGTH'|'FLAGS'|'GEOMETRY', blob? } (qc::parseConfigBlob). */
export function parseConfigBlob(b) {
  if (!b || b.length < BLOB_FIXED || b.length > MAX_BLOB) return { status: 'LENGTH' };
  const n = b[4];
  if (n < MIN_VERTICES || n > MAX_VERTICES || b.length !== BLOB_FIXED + 8 * n) return { status: 'LENGTH' };
  const vertices = [];
  for (let i = 0; i < n; i++) vertices.push({ lat: b.readInt32LE(5 + 8 * i), lon: b.readInt32LE(9 + 8 * i) });
  const t = 5 + 8 * n;
  const blob = { version: b.readUInt32LE(0), vertices, boundaryMarginM: b.readUInt16LE(t), validUntil: b.readUInt32LE(t + 2), policyFlags: b[t + 6] };
  if (blob.policyFlags & 0xfc) return { status: 'FLAGS' };
  if (!geofenceValid(vertices)) return { status: 'GEOMETRY' };
  return { status: 'OK', blob };
}

export const fragmentCountFor = (total) => Math.ceil(total / FRAG_DATA);
export const fragmentOffset = (i) => i * FRAG_DATA;
export function fragmentLen(total, i) {
  const c = fragmentCountFor(total);
  if (i >= c) return 0;
  return i + 1 < c ? FRAG_DATA : total - FRAG_DATA * (c - 1);
}
/** validUntil == 0 is ALREADY EXPIRED (fail closed). */
export const blobProtectionAvailable = (b, timeValid, utcSec) => !(!timeValid || b.validUntil === 0) && utcSec <= b.validUntil;

// ---------------------------------------------------------------- airtime: SF10 BW125 CR4/5 preamble 8 explicit header CRC on, exact integer microseconds
export function airtimeUs(pl) {
  if (!(pl > 0)) return 0;
  const num = 8 * pl + 4;
  const np = 8 + Math.floor((num + 39) / 40) * 5;
  return 100352 + np * 8192;
}
export const airtimeUsForPlaintext = (ptLen) => airtimeUs(ptLen + HEADER_LEN + MIC_LEN);

/** Rolling 36 s per hour (1 % of an hour) per transmitter; every frame that was sent counts, lost or not (qc::AirtimeBudget). */
export class AirtimeBudget {
  static RING = 128;
  constructor(permille = 10) { this.permille = Math.min(permille, 10); this.reset(); }
  reset() { this.e = []; }
  /** After a reboot the earlier hour is unknown: assume the WORST case (the whole budget was just used), pre-charge it in full (qc::AirtimeBudget). */
  startAfterReboot(nowMs) { this.reset(); this.e.push({ ms: nowMs >>> 0, us: this.limitUs() > 7_000_000 ? this.limitUs() - 7_000_000 : this.limitUs() }); } // kBootAllowanceUs of the core
  limitUs() { return Math.floor(3600000000 / 1000) * this.permille; }
  usedUs(nowMs) { let s = 0; for (const x of this.e) if (((nowMs - x.ms) >>> 0) < 3600000) s += x.us; return s; }
  canTransmit(nowMs, us) { return this.permille !== 0 && this.usedUs(nowMs) + us <= this.limitUs(); }
  record(nowMs, us) {
    while (this.e.length && ((nowMs - this.e[0].ms) >>> 0) >= 3600000) this.e.shift();
    if (this.e.length >= AirtimeBudget.RING) return false;
    this.e.push({ ms: nowMs >>> 0, us });
    return true;
  }
}

// ---------------------------------------------------------------- replay window 32 per (senderId, direction, senderBootId)
export class ReplayWindow {
  static SERIAL_LEN = 11;
  constructor() { this.reset(); }
  reset() { this.have = false; this.boot = 0; this.high = 0; this.bitmap = 0; }
  /** 'ACCEPT' | 'ACCEPT_NEW_BOOT' | 'DUPLICATE' | 'TOO_OLD' | 'BOOT_ROLLBACK'; no state change. */
  check(boot, seq) {
    if (!this.have) return 'ACCEPT_NEW_BOOT';
    if (boot > this.boot) return 'ACCEPT_NEW_BOOT';
    if (boot < this.boot) return 'BOOT_ROLLBACK';
    if (seq > this.high) return 'ACCEPT';
    const off = this.high - seq;
    if (off >= 32) return 'TOO_OLD';
    return (this.bitmap >>> off) & 1 ? 'DUPLICATE' : 'ACCEPT';
  }
  commit(boot, seq) {
    if (!this.have || boot > this.boot) { this.have = true; this.boot = boot; this.high = seq; this.bitmap = 1; return; }
    if (boot < this.boot) return;
    if (seq > this.high) {
      const sh = seq - this.high;
      this.bitmap = sh >= 32 ? 0 : (this.bitmap << sh) >>> 0;
      this.bitmap = (this.bitmap | 1) >>> 0; this.high = seq;
    } else {
      const off = this.high - seq;
      if (off < 32) this.bitmap = (this.bitmap | (1 << off)) >>> 0;
    }
  }
  serialize() {
    const o = Buffer.alloc(ReplayWindow.SERIAL_LEN);
    o.writeUInt32LE(this.boot, 0); o.writeUInt16LE(this.high, 4); o.writeUInt32LE(this.bitmap, 6); o[10] = this.have ? 1 : 0;
    return o;
  }
  deserialize(b) {
    if (!b || b.length !== ReplayWindow.SERIAL_LEN || b[10] > 1) return false;
    this.boot = b.readUInt32LE(0); this.high = b.readUInt16LE(4); this.bitmap = b.readUInt32LE(6); this.have = b[10] === 1;
    if (this.have && !(this.bitmap & 1)) { this.reset(); return false; }
    return true;
  }
}
