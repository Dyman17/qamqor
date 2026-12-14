// Link-layer tests: identity and counters, replay window, config transfer, CONFIG_CLEAR 0x15, commands. Port of the behaviour
// that esp/core/tests/test_link*.cpp pin down, plus the base decision rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as K from './lora-codec.mjs';
import { AirtimeBudget } from './lora-codec.mjs';
import { BaseRadio, CollarLink, MemStore, SR, SenderCounters, TelemetryQueue, baseNextAction, newBaseTransfer } from './lora-link.mjs';

const COLLAR = 1001, BASE = 0xba5e0001, UTC = 1_800_000_000;

function ring(n, version, { validUntil = UTC + 86400, flags = 1, lat = 436500000, lon = 511500000 } = {}) {
  const vertices = Array.from({ length: n }, (_, i) => { const a = (2 * Math.PI * i) / n, r = i % 2 ? 150000 : 250000; return { lat: lat + Math.round(r * Math.sin(a)), lon: lon + Math.round(r * Math.cos(a)) }; });
  return K.buildConfigBlob({ version, vertices, boundaryMarginM: 3, validUntil, policyFlags: flags });
}

function harness({ caps, init = true } = {}) {
  const store = new MemStore();
  assert.equal(CollarLink.provision(store, true), true);
  const link = new CollarLink(caps);
  if (init) assert.equal(link.init(store, COLLAR, BASE), true);
  const aead = new K.CcmAead(K.testKey(COLLAR, BASE));
  const h = { store, link, aead, seq: 0, boot: 1, now: 1000 };
  /** a downlink frame from the base with a fresh txSeq (or an explicit one) */
  h.frame = (payload, { seq, boot, sender = BASE, key = aead } = {}) => K.sealFrame(key, { type: payload.type, senderId: sender, bootId: boot ?? h.boot, txSeq: seq ?? h.seq++ }, K.encodePayload(payload));
  h.rx = (payload, opts) => link.onFrame(aead, h.frame(payload, opts), (h.now += 100), true, UTC);
  h.rxRaw = (f) => link.onFrame(aead, f, (h.now += 100), true, UTC);
  h.up = (sample = null, wantStatus = false, budget) => link.buildUplink(aead, sample, wantStatus, (h.now += 100), budget);
  h.reboot = () => { assert.equal(link.init(store, COLLAR, BASE), true); h.now += 1000; };
  /** a complete, valid transfer of `blob`: BEGIN, all fragments, COMMIT. Returns the rx results. */
  h.install = (blob, version) => {
    const out = [h.rx({ type: 0x10, configVersion: version, totalBytes: blob.length, fragmentCount: K.fragmentCountFor(blob.length), blobCrc: K.crc32(blob) })];
    for (let i = 0; i < K.fragmentCountFor(blob.length); i++) out.push(h.rx({ type: 0x11, configVersion: version, index: i, count: K.fragmentCountFor(blob.length), data: blob.subarray(K.fragmentOffset(i), K.fragmentOffset(i) + K.fragmentLen(blob.length, i)) }));
    out.push(h.rx({ type: 0x12, configVersion: version }));
    return out;
  };
  h.sample = { sampleBootId: 1, sampleSeq: 0, fixTime: UTC, lat: 436500000, lon: 511500000, accuracyM: 5, batteryMv: 3900, flags: 3 };
  return h;
}
const decodeUp = (frame, aead) => { const o = K.openFrame(aead, frame); return { ...o.header, p: K.decodePayload(o.header.type, o.pt) }; };

// ---------------------------------------------------------------- identity
test('identity: txSeq is fresh for every attempt (also a retransmitted sample), separate from the sender boot id', () => {
  const h = harness();
  const seqs = [];
  for (let i = 0; i < 4; i++) { const u = h.up(h.sample); assert.equal(u.kind, 'TELEMETRY'); const d = decodeUp(u.frame, h.aead); seqs.push(d.txSeq); assert.equal(d.p.sampleSeq, 0); assert.equal(d.p.sampleBootId, 1); assert.equal(d.bootId, h.link.txBootId()); }
  assert.deepEqual(seqs, [0, 1, 2, 3]);
  const f1 = h.up(h.sample).frame, f2 = h.up(h.sample).frame;
  assert.notDeepEqual(f1, f2); // same sample, different txSeq: different ciphertext
  assert.equal(h.link.bootId(), 1); // provision wrote 0, init reserved 1
});

test('identity: a reboot reserves a NEW persisted boot id, txSeq restarts at 0, a base reboot takes its own counter', () => {
  const h = harness();
  const before = decodeUp(h.up(h.sample).frame, h.aead);
  h.reboot();
  assert.equal(h.link.bootId(), 2);
  const after = decodeUp(h.up(h.sample).frame, h.aead);
  assert.equal(after.bootId, 2); assert.equal(after.txSeq, 0); assert.equal(before.bootId, 1);
  assert.ok(K.buildNonce(COLLAR, 1, 5, 0).compare(K.buildNonce(COLLAR, 2, 5, 0)) !== 0);
  const bs = new MemStore(); SenderCounters.provision(bs);
  const a = new SenderCounters(bs, BASE); assert.equal(a.init(), true);
  assert.deepEqual(a.next(), { bootId: 1, txSeq: 0 });
  const b = new SenderCounters(bs, BASE); assert.equal(b.init(), true); // the base rebooted
  assert.deepEqual(b.next(), { bootId: 2, txSeq: 0 });
  assert.notEqual(K.buildNonce(COLLAR, 2, 0, 0).toString('hex'), K.buildNonce(BASE, 2, 0, 1).toString('hex')); // collar and base never share a nonce
});

test('identity: txSeq exhaustion takes a new persisted boot id, the sample boot id is unchanged, counter failure = radio off', () => {
  const h = harness();
  h.link.seqNext = 0xffff;
  const last = decodeUp(h.up(h.sample).frame, h.aead);
  assert.equal(last.txSeq, 0xffff); assert.equal(last.bootId, 1);
  const next = decodeUp(h.up(h.sample).frame, h.aead);
  assert.equal(next.bootId, 2); assert.equal(next.txSeq, 0); // never wraps
  assert.equal(h.link.bootId(), 1); assert.equal(h.link.txBootId(), 2);
  assert.equal(h.store.read(SR.BOOT_COUNTER).buf.readUInt32LE(0), 2);

  const bad = harness();
  bad.link.seqNext = 0x10000;
  bad.store.failWriteOf = SR.BOOT_COUNTER; // reservation cannot be persisted
  const r = bad.up(bad.sample);
  assert.equal(r.frame, null); assert.equal(bad.link.radioOk(), false); assert.equal(bad.link.signalsInhibited(), true);
  assert.equal(bad.up(bad.sample).frame, null); // radio stays off
  assert.equal(bad.rx({ type: 0x12, configVersion: 1 }), 'RADIO_OFF');

  const mismatch = harness(); mismatch.link.seqNext = 0x10000;
  mismatch.store.write(SR.BOOT_COUNTER, Buffer.concat([Buffer.from([9, 0, 0, 0]), Buffer.alloc(4)])); // someone else changed it (and corrupted the CRC)
  assert.equal(mismatch.up(mismatch.sample).frame, null); assert.equal(mismatch.link.radioOffReason ?? mismatch.link.off, 1);
});

test('identity: init() without a provisioned counter, with a corrupt counter, or with a failing store keeps the radio OFF', () => {
  const empty = new MemStore(); const l1 = new CollarLink();
  assert.equal(l1.init(empty, COLLAR, BASE), false); assert.equal(l1.radioOk(), false); // erased flash with the same key would repeat nonces
  const s = new MemStore(); CollarLink.provision(s, true); s.write(SR.BOOT_COUNTER, Buffer.from('xxxxxxxx'));
  assert.equal(new CollarLink().init(s, COLLAR, BASE), false);
  const w = new MemStore(); CollarLink.provision(w, true); w.failAllWrites = true;
  const l3 = new CollarLink(); assert.equal(l3.init(w, COLLAR, BASE), false); assert.equal(l3.signalsInhibited(), true);
  const nostore = new CollarLink(); assert.equal(nostore.init(null, COLLAR, BASE), false);
  const p = new MemStore(); CollarLink.provision(p, true);
  assert.equal(CollarLink.provision(p, false), false); // a valid counter is never reset without a new key
  assert.equal(CollarLink.provision(p, true), true);
});

// ---------------------------------------------------------------- replay and authentication
test('downlink: bad MIC, wrong sender, wrong direction, malformed payload change no state; replay window 32 incl. out-of-order', () => {
  const h = harness();
  const good = h.frame({ type: 0x20, cmdSeq: 1, command: 1, argument: 120, expiresAt: UTC + 600 }, { seq: 10 });
  const tampered = Buffer.from(good); tampered[15] ^= 1;
  assert.equal(h.rxRaw(tampered), 'BAD_MIC');
  assert.equal(h.link.lastCmdSeq, 0); assert.equal(h.rxRaw(good), 'APPLIED'); // the bad copy did NOT burn txSeq 10
  assert.equal(h.rxRaw(good), 'REPLAY_REJECT');
  assert.equal(h.rx({ type: 0x12, configVersion: 1 }, { sender: 777 }), 'WRONG_SENDER');
  const up = K.sealFrame(h.aead, { type: 0x13, senderId: BASE, bootId: 1, txSeq: 50 }, K.encodePayload({ type: 0x13, configVersion: 1, status: 0 }));
  assert.equal(h.rxRaw(up), 'WRONG_DIRECTION');
  assert.equal(h.rxRaw(Buffer.alloc(20)), 'BAD_LENGTH');
  assert.equal(h.rxRaw(Buffer.alloc(40)), 'BAD_HEADER');
  const badPayload = h.frame({ type: 0x12, configVersion: 1 }); // valid
  const short = K.sealFrame(h.aead, { type: 0x12, senderId: BASE, bootId: 1, txSeq: 60 }, Buffer.from([1, 0, 0])); // 3-byte plaintext
  assert.equal(h.rxRaw(short), 'BAD_PAYLOAD');
  assert.equal(h.rxRaw(badPayload), 'IGNORED');
  // out of order but inside the window is fresh, older than 32 is not
  assert.equal(h.rx({ type: 0x12, configVersion: 1 }, { seq: 40 }), 'IGNORED');
  assert.equal(h.rx({ type: 0x12, configVersion: 1 }, { seq: 20 }), 'IGNORED'); // 40 - 20 = 20 < 32: accepted (no effect: no transfer)
  assert.equal(h.rx({ type: 0x12, configVersion: 1 }, { seq: 20 }), 'REPLAY_REJECT');
  assert.equal(h.rx({ type: 0x12, configVersion: 1 }, { seq: 8 }), 'REPLAY_REJECT'); // 40 - 8 = 32: too old
  assert.equal(h.rx({ type: 0x12, configVersion: 1 }, { seq: 9 }), 'IGNORED');
  assert.equal(h.rx({ type: 0x12, configVersion: 1 }, { boot: 0, seq: 100 }), 'REPLAY_REJECT'); // boot rollback
});

test('replay state is durable: the old frame is still rejected after a reboot; a store fault on the replay record = radio off', () => {
  const h = harness();
  const f = h.frame({ type: 0x20, cmdSeq: 1, command: 1, argument: 90, expiresAt: UTC + 600 });
  assert.equal(h.rxRaw(f), 'APPLIED');
  h.reboot();
  assert.equal(h.rxRaw(f), 'REPLAY_REJECT');
  h.store.failWriteOf = SR.REPLAY_BASE;
  assert.equal(h.rx({ type: 0x12, configVersion: 1 }), 'STORE_FAULT');
  assert.equal(h.link.radioOk(), false);
  assert.equal(h.rx({ type: 0x12, configVersion: 1 }), 'RADIO_OFF');
});

// ---------------------------------------------------------------- config transfer
test('config: BEGIN, fragments in any order, duplicates are no-ops, COMMIT installs atomically, CONFIG_ACK(APPLIED) once', () => {
  const h = harness();
  const blob = ring(30, 7); // 252 bytes = 2 fragments (229 + 23)
  assert.equal(blob.length, 252);
  const begin = { type: 0x10, configVersion: 7, totalBytes: 252, fragmentCount: 2, blobCrc: K.crc32(blob) };
  const frag = (i) => ({ type: 0x11, configVersion: 7, index: i, count: 2, data: blob.subarray(K.fragmentOffset(i), K.fragmentOffset(i) + K.fragmentLen(252, i)) });
  assert.equal(h.rx(frag(1)), 'IGNORED'); // before BEGIN
  assert.equal(h.rx(begin), 'APPLIED'); assert.equal(h.link.receiving(), true);
  assert.equal(decodeUp(h.up().frame, h.aead).p.mask, 0);
  assert.equal(h.rx(frag(1)), 'APPLIED'); assert.equal(h.rx(frag(1)), 'IGNORED'); // duplicate
  assert.equal(h.link.mask, 2);
  assert.equal(h.rx({ type: 0x12, configVersion: 7 }), 'IGNORED'); // incomplete COMMIT: no state change
  assert.equal(h.link.hasCfg, false);
  const progress = decodeUp(h.up().frame, h.aead).p;
  assert.deepEqual([progress.type, progress.configVersion, progress.mask, progress.state], [0x14, 7, 2, 1]);
  assert.equal(h.rx(begin), 'IGNORED'); assert.equal(h.link.mask, 2); // identical BEGIN keeps the mask
  assert.equal(h.rx(frag(0)), 'APPLIED');
  assert.equal(h.rx({ type: 0x12, configVersion: 7 }), 'APPLIED');
  assert.equal(h.link.hasCfg, true); assert.equal(h.link.appliedConfigVersion(), 7); assert.equal(h.link.configGeneration(), 1);
  const ack = h.up(h.sample); assert.equal(ack.kind, 'CONFIG_ACK'); assert.deepEqual(decodeUp(ack.frame, h.aead).p, { type: 0x13, configVersion: 7, status: 0 });
  assert.equal(h.up(h.sample).kind, 'TELEMETRY'); // no ACK-of-ACK, no repeat
  assert.equal(h.rx({ type: 0x12, configVersion: 7 }), 'APPLIED'); // COMMIT for the applied version: lost-ACK recovery
  assert.equal(h.up(h.sample).kind, 'CONFIG_ACK');
  assert.equal(h.rx(begin), 'APPLIED'); assert.equal(h.up(h.sample).kind, 'CONFIG_ACK'); // BEGIN for the applied version: APPLIED again
});

test('config: rejections keep the OLD config (CRC, length, geometry, version) and report the right status', () => {
  const h = harness();
  h.install(ring(8, 3), 3); h.up(h.sample);
  assert.equal(h.link.appliedConfigVersion(), 3);
  const gen = h.link.configGeneration();
  const status = () => decodeUp(h.up(h.sample).frame, h.aead).p;
  // CRC: the BEGIN promises a CRC the data does not have
  const b4 = ring(8, 4);
  h.rx({ type: 0x10, configVersion: 4, totalBytes: b4.length, fragmentCount: 1, blobCrc: K.crc32(b4) ^ 1 });
  h.rx({ type: 0x11, configVersion: 4, index: 0, count: 1, data: b4 }); h.rx({ type: 0x12, configVersion: 4 });
  assert.deepEqual(status(), { type: 0x13, configVersion: 4, status: 1 });
  assert.equal(h.link.appliedConfigVersion(), 3); assert.equal(h.link.configGeneration(), gen); assert.equal(h.link.receiving(), false);
  // length: inconsistent BEGIN
  h.rx({ type: 0x10, configVersion: 5, totalBytes: 45, fragmentCount: 1, blobCrc: 0 });
  assert.deepEqual(status(), { type: 0x13, configVersion: 5, status: 2 });
  h.rx({ type: 0x10, configVersion: 5, totalBytes: 76, fragmentCount: 2, blobCrc: 0 });
  assert.equal(status().status, 2); // count does not match ceil(total/229)
  // geometry: a bow-tie
  const bow = K.buildConfigBlob({ version: 6, vertices: [{ lat: 0, lon: 0 }, { lat: 100000, lon: 100000 }, { lat: 0, lon: 100000 }, { lat: 100000, lon: 0 }], boundaryMarginM: 0, validUntil: UTC + 100, policyFlags: 1 });
  h.rx({ type: 0x10, configVersion: 6, totalBytes: bow.length, fragmentCount: 1, blobCrc: K.crc32(bow) });
  h.rx({ type: 0x11, configVersion: 6, index: 0, count: 1, data: bow }); h.rx({ type: 0x12, configVersion: 6 });
  assert.deepEqual(status(), { type: 0x13, configVersion: 6, status: 3 });
  // blob version differs from the transfer version
  const wrong = ring(8, 99);
  h.rx({ type: 0x10, configVersion: 8, totalBytes: wrong.length, fragmentCount: 1, blobCrc: K.crc32(wrong) });
  h.rx({ type: 0x11, configVersion: 8, index: 0, count: 1, data: wrong }); h.rx({ type: 0x12, configVersion: 8 });
  assert.equal(status().status, 4);
  // lower version than applied
  h.rx({ type: 0x10, configVersion: 2, totalBytes: 76, fragmentCount: 1, blobCrc: 0 });
  assert.deepEqual(status(), { type: 0x13, configVersion: 2, status: 4 });
  assert.equal(h.link.appliedConfigVersion(), 3); assert.equal(h.link.configGeneration(), gen); assert.equal(h.link.hasCfg, true);
});

test('config: wrong-sized or mismatching fragments are ignored; a different BEGIN for the active version restarts with REJECTED_LENGTH', () => {
  const h = harness();
  const blob = ring(30, 7);
  const begin = { type: 0x10, configVersion: 7, totalBytes: 252, fragmentCount: 2, blobCrc: K.crc32(blob) };
  h.rx(begin);
  assert.equal(h.rx({ type: 0x11, configVersion: 7, index: 0, count: 2, data: blob.subarray(0, 100) }), 'IGNORED'); // not 229 bytes
  assert.equal(h.rx({ type: 0x11, configVersion: 8, index: 0, count: 2, data: blob.subarray(0, 229) }), 'IGNORED'); // other version
  assert.equal(h.rx({ type: 0x11, configVersion: 7, index: 0, count: 3, data: blob.subarray(0, 229) }), 'IGNORED'); // other count
  assert.equal(h.link.mask, 0);
  h.rx({ type: 0x11, configVersion: 7, index: 0, count: 2, data: blob.subarray(0, 229) });
  const evil = Buffer.from(blob.subarray(0, 229)); evil[0] ^= 1;
  assert.equal(h.rx({ type: 0x11, configVersion: 7, index: 0, count: 2, data: evil }), 'IGNORED'); // a different chunk never overwrites a stored one
  assert.equal(h.rx({ ...begin, blobCrc: begin.blobCrc ^ 1 }), 'APPLIED');
  assert.equal(h.link.receiving(), false);
  assert.deepEqual(decodeUp(h.up().frame, h.aead).p, { type: 0x13, configVersion: 7, status: 2 });
});

test('config: the partial transfer is RAM only: lost on reboot, dropped after 30 min without an accepted frame, the active fence stays', () => {
  const h = harness();
  h.install(ring(8, 3), 3);
  const blob = ring(30, 4);
  h.rx({ type: 0x10, configVersion: 4, totalBytes: 252, fragmentCount: 2, blobCrc: K.crc32(blob) });
  h.rx({ type: 0x11, configVersion: 4, index: 0, count: 2, data: blob.subarray(0, 229) });
  h.reboot();
  assert.equal(h.link.receiving(), false); assert.equal(h.link.appliedConfigVersion(), 3); assert.equal(h.link.hasCfg, true); // the stored config reloads
  h.rx({ type: 0x10, configVersion: 4, totalBytes: 252, fragmentCount: 2, blobCrc: K.crc32(blob) });
  assert.equal(h.link.receiving(), true);
  h.now += 29 * 60_000; h.link.tick(h.now); assert.equal(h.link.receiving(), true);
  h.rx({ type: 0x11, configVersion: 4, index: 0, count: 2, data: blob.subarray(0, 229) }); // an accepted frame refreshes the timer
  h.now += 29 * 60_000; h.link.tick(h.now); assert.equal(h.link.receiving(), true);
  h.now += 90_000; h.link.tick(h.now); assert.equal(h.link.receiving(), false);
  const idle = h.up(h.sample); assert.equal(idle.kind, 'TELEMETRY'); // IDLE: no PROGRESS, the base restarts from BEGIN
});

test('config: a failed persist at COMMIT never installs (old config stays in RAM), is never acknowledged, and switches the radio off', () => {
  const h = harness();
  h.install(ring(8, 3), 3); h.up(h.sample);
  const blob = ring(8, 4);
  h.rx({ type: 0x10, configVersion: 4, totalBytes: blob.length, fragmentCount: 1, blobCrc: K.crc32(blob) });
  h.rx({ type: 0x11, configVersion: 4, index: 0, count: 1, data: blob });
  h.store.failWriteOf = SR.CONFIG_ACTIVE;
  assert.equal(h.rx({ type: 0x12, configVersion: 4 }), 'STORE_FAULT');
  assert.equal(h.link.appliedConfigVersion(), 3); assert.equal(h.link.pendingConfigAck?.() ?? h.link.pendCfgAck, false);
  assert.equal(h.link.radioOk(), false);
  // flash still holds v3 after a reboot
  h.store.failWriteOf = -1; h.reboot();
  assert.equal(h.link.appliedConfigVersion(), 3);
});

// ---------------------------------------------------------------- base decision rule
test('base: BEGIN, lowest missing fragment by mask, COMMIT when complete, stop on CONFIG_ACK / STATUS, REJECTED is not success, 12-downlink cap', () => {
  const t = newBaseTransfer({ version: 9, totalBytes: 524, fragmentCount: 3, blobCrc: 1 });
  const obs = (o) => ({ kind: 'OTHER', configVersion: 0, mask: 0, state: 0, ackStatus: 0, ...o });
  assert.equal(baseNextAction(t, obs({})).kind, 'BEGIN');
  const p = (mask) => obs({ kind: 'PROGRESS', configVersion: 9, mask, state: 1 });
  assert.deepEqual(baseNextAction(t, p(0)), { kind: 'FRAGMENT', fragIndex: 0 });
  assert.deepEqual(baseNextAction(t, p(0b001)), { kind: 'FRAGMENT', fragIndex: 1 });
  assert.deepEqual(baseNextAction(t, p(0b101)), { kind: 'FRAGMENT', fragIndex: 1 }); // lowest MISSING
  assert.deepEqual(baseNextAction(t, p(0b110)), { kind: 'FRAGMENT', fragIndex: 0 });
  assert.equal(baseNextAction(t, p(0b111)).kind, 'COMMIT');
  assert.equal(baseNextAction(t, obs({ kind: 'PROGRESS', configVersion: 8, mask: 7, state: 1 })).kind, 'BEGIN'); // another version
  assert.equal(baseNextAction(t, obs({ kind: 'PROGRESS', configVersion: 9, mask: 7, state: 0 })).kind, 'BEGIN'); // IDLE
  assert.equal(t.downlinks, 8);
  assert.equal(baseNextAction(t, obs({ kind: 'CONFIG_ACK', configVersion: 9, ackStatus: 0 })).kind, 'DONE');
  assert.equal(baseNextAction(t, obs({})).kind, 'DONE');
  const s = newBaseTransfer({ version: 9, totalBytes: 44, fragmentCount: 1, blobCrc: 1 });
  assert.equal(baseNextAction(s, obs({ kind: 'STATUS', configVersion: 9 })).kind, 'DONE');
  const r = newBaseTransfer({ version: 9, totalBytes: 44, fragmentCount: 1, blobCrc: 1 });
  assert.equal(baseNextAction(r, obs({ kind: 'CONFIG_ACK', configVersion: 9, ackStatus: 1 })).kind, 'REJECTED');
  assert.equal(r.rejectStatus, 1); assert.equal(r.done, false);
  const cap = newBaseTransfer({ version: 9, totalBytes: 44, fragmentCount: 1, blobCrc: 1 });
  for (let i = 0; i < 12; i++) assert.equal(baseNextAction(cap, obs({})).kind, 'BEGIN');
  assert.equal(baseNextAction(cap, obs({})).kind, 'FAILED'); assert.equal(cap.failed, true);
  const clr = newBaseTransfer({ version: 3, clear: true });
  assert.equal(baseNextAction(clr, obs({ kind: 'PROGRESS', configVersion: 3, mask: 0, state: 1 })).kind, 'CLEAR'); // after ANY uplink
  assert.equal(baseNextAction(clr, obs({ kind: 'CONFIG_ACK', configVersion: 3, ackStatus: 4 })).kind, 'REJECTED');
});

// ---------------------------------------------------------------- CONFIG_CLEAR 0x15
const clear = (v) => ({ type: 0x15, configVersion: v });
const ackOf = (h) => decodeUp(h.up(h.sample).frame, h.aead).p;

test('clear: v > applied drops the fence, persists "cleared at v" (one record, read back), CONFIG_ACK(APPLIED); duplicate re-acks without a write', () => {
  const h = harness();
  h.install(ring(8, 3), 3); h.up(h.sample);
  const gen = h.link.configGeneration();
  assert.equal(h.rx(clear(4)), 'APPLIED');
  assert.equal(h.link.hasCfg, false); assert.equal(h.link.cleared, true); assert.equal(h.link.appliedConfigVersion(), 4); assert.equal(h.link.configGeneration(), gen + 1);
  assert.equal(h.link.protectionAvailable(true, UTC), false);
  assert.deepEqual(ackOf(h), { type: 0x13, configVersion: 4, status: 0 });
  const writes = h.store.writes;
  assert.equal(h.rx(clear(4)), 'APPLIED'); // duplicate (a lost ACK): no new flash write for the record itself except the replay window
  assert.equal(h.store.writes, writes + 1); // only REPLAY_BASE
  assert.deepEqual(ackOf(h), { type: 0x13, configVersion: 4, status: 0 });
  // STATUS and CMD_ACK report the cleared version
  assert.deepEqual(decodeUp(h.up(null, true).frame, h.aead).p, { type: 0x21, configVersion: 4, lastCmdSeq: 0 });
});

test('clear: stale (lower, or equal to an applied FENCE version) is REJECTED_VERSION and changes nothing', () => {
  const h = harness();
  h.install(ring(8, 5), 5); h.up(h.sample);
  assert.equal(h.rx(clear(4)), 'APPLIED'); assert.deepEqual(ackOf(h), { type: 0x13, configVersion: 4, status: 4 });
  assert.equal(h.rx(clear(5)), 'APPLIED'); assert.deepEqual(ackOf(h), { type: 0x13, configVersion: 5, status: 4 }); // equal to the fence version
  assert.equal(h.link.hasCfg, true); assert.equal(h.link.appliedConfigVersion(), 5);
  h.rx(clear(6)); h.up(h.sample);
  assert.equal(h.rx(clear(5)), 'APPLIED'); assert.equal(ackOf(h).status, 4); // below the cleared version
  assert.equal(h.link.appliedConfigVersion(), 6);
});

test('clear: malformed (version 0, wrong length) is rejected without state change', () => {
  const h = harness();
  h.install(ring(8, 5), 5);
  assert.equal(h.rxRaw(K.sealFrame(h.aead, { type: 0x15, senderId: BASE, bootId: 1, txSeq: 80 }, Buffer.alloc(4))), 'BAD_PAYLOAD'); // version 0
  assert.equal(K.encodePayload(clear(0)), null);
  const f = K.sealFrame(h.aead, { type: 0x15, senderId: BASE, bootId: 1, txSeq: 90 }, Buffer.from([6, 0, 0, 0, 0]));
  assert.equal(h.rxRaw(f), 'BAD_PAYLOAD');
  assert.equal(h.link.hasCfg, true);
});

test('clear during a transfer: v >= the transfer version discards the partial; v < it keeps the partial and its COMMIT replaces the cleared state', () => {
  const h = harness();
  h.install(ring(8, 3), 3); h.up(h.sample);
  const b5 = ring(8, 5);
  const start = (b, v) => { h.rx({ type: 0x10, configVersion: v, totalBytes: b.length, fragmentCount: 1, blobCrc: K.crc32(b) }); h.rx({ type: 0x11, configVersion: v, index: 0, count: 1, data: b }); };
  start(b5, 5);
  assert.equal(h.rx(clear(5)), 'APPLIED'); assert.equal(h.link.receiving(), false); assert.equal(h.link.cleared, true); // clear >= partial: partial gone
  assert.equal(h.rx({ type: 0x12, configVersion: 5 }), 'IGNORED'); h.up(h.sample);
  const h2 = harness();
  h2.install(ring(8, 3), 3); h2.up(h2.sample);
  h2.rx({ type: 0x10, configVersion: 9, totalBytes: 76, fragmentCount: 1, blobCrc: K.crc32(ring(8, 9)) });
  h2.rx({ type: 0x11, configVersion: 9, index: 0, count: 1, data: ring(8, 9) });
  assert.equal(h2.rx(clear(6)), 'APPLIED'); // older than the partial, newer than the applied fence: applied at once
  assert.equal(h2.link.hasCfg, false); assert.equal(h2.link.cleared, true); assert.equal(h2.link.receiving(), true); assert.equal(h2.link.mask, 1);
  assert.equal(h2.rx({ type: 0x12, configVersion: 9 }), 'APPLIED');
  assert.equal(h2.link.hasCfg, true); assert.equal(h2.link.cleared, false); assert.equal(h2.link.appliedConfigVersion(), 9);
  // a REJECTED (stale) clear never touches a transfer
  const h3 = harness(); h3.install(ring(8, 5), 5); h3.up(h3.sample);
  h3.rx({ type: 0x10, configVersion: 9, totalBytes: 76, fragmentCount: 1, blobCrc: 1 });
  h3.rx(clear(2)); assert.equal(h3.link.receiving(), true);
});

test('clear after a reboot: the cleared version is persisted; BEGIN <= it is refused (equal is NOT acked APPLIED); a higher BEGIN reassigns a fence', () => {
  const h = harness();
  h.install(ring(8, 3), 3); h.up(h.sample);
  h.rx(clear(4)); h.up(h.sample);
  h.reboot();
  assert.equal(h.link.hasCfg, false); assert.equal(h.link.cleared, true); assert.equal(h.link.appliedConfigVersion(), 4);
  assert.deepEqual(decodeUp(h.up(null, true).frame, h.aead).p, { type: 0x21, configVersion: 4, lastCmdSeq: 0 });
  assert.equal(h.rx(clear(4)), 'APPLIED'); assert.equal(ackOf(h).status, 0); // still idempotent
  const b = ring(8, 4);
  h.rx({ type: 0x10, configVersion: 4, totalBytes: b.length, fragmentCount: 1, blobCrc: K.crc32(b) });
  assert.deepEqual(ackOf(h), { type: 0x13, configVersion: 4, status: 4 }); // not APPLIED: no fence was installed
  h.rx({ type: 0x10, configVersion: 3, totalBytes: b.length, fragmentCount: 1, blobCrc: 0 }); assert.equal(ackOf(h).status, 4);
  const gen = h.link.configGeneration();
  assert.deepEqual(h.install(ring(8, 7), 7).map((r) => r), ['APPLIED', 'APPLIED', 'APPLIED']);
  assert.equal(h.link.hasCfg, true); assert.equal(h.link.cleared, false); assert.equal(h.link.appliedConfigVersion(), 7); assert.equal(h.link.configGeneration(), gen + 1);
  h.up(h.sample); h.reboot(); assert.equal(h.link.hasCfg, true); assert.equal(h.link.cleared, false); // the fence record replaced the cleared one
});

test('clear: a failed persist is never APPLIED, the geometry is dropped (silent), the radio goes off; flash keeps the old fence for the retry after a reboot', () => {
  const h = harness();
  h.install(ring(8, 3), 3); h.up(h.sample);
  h.store.failWriteOf = SR.CONFIG_ACTIVE;
  assert.equal(h.rx(clear(4)), 'STORE_FAULT');
  assert.equal(h.link.hasCfg, false); assert.equal(h.link.protectionAvailable(true, UTC), false); assert.equal(h.link.signalsInhibited(), true);
  assert.equal(h.up(h.sample).frame, null); // no ACK at all
  h.store.failWriteOf = -1; h.reboot();
  assert.equal(h.link.hasCfg, true); assert.equal(h.link.appliedConfigVersion(), 3);
  assert.equal(h.rx(clear(4)), 'APPLIED'); assert.equal(ackOf(h).status, 0); // the base retried with a fresh txSeq
  // read-back mismatch is a failure too
  const h2 = harness(); h2.install(ring(8, 3), 3);
  const w = h2.store.write.bind(h2.store);
  h2.store.write = (id, b) => (id === SR.CONFIG_ACTIVE && b.length === 12 ? w(id, Buffer.alloc(12)) : w(id, b));
  assert.equal(h2.rx(clear(4)), 'STORE_FAULT');
});

test('clear without the capability: unknown type, rejected without state change, no ack at all (the base will exhaust 12 attempts)', () => {
  const h = harness({ caps: { clear: false } });
  h.install(ring(8, 3), 3); h.up(h.sample);
  assert.equal(h.rx(clear(4)), 'BAD_HEADER');
  assert.equal(h.link.hasCfg, true); assert.equal(h.link.cleared, false); assert.equal(h.link.appliedConfigVersion(), 3);
  assert.equal(h.up(h.sample).kind, 'TELEMETRY'); // nothing to acknowledge
  assert.equal(h.rx({ type: 0x12, configVersion: 3 }), 'APPLIED'); // other frames still work; the burned txSeq did not enter the replay window
});

// ---------------------------------------------------------------- commands
const cmd = (seq, argument, extra = {}) => ({ type: 0x20, cmdSeq: seq, command: 1, argument, expiresAt: UTC + 600, ...extra });

test('commands: applied, invalid argument, unknown command, expired / untrusted time are separate outcomes, never an effect on rejection', () => {
  const h = harness();
  h.rx(cmd(1, 600)); assert.deepEqual(ackOf(h), { type: 0x02, cmdSeq: 1, status: 0, appliedConfigVersion: 0 }); assert.equal(h.link.pollSeconds(), 600);
  h.rx(cmd(2, 59)); assert.equal(ackOf(h).status, 1); assert.equal(h.link.pollSeconds(), 600);
  h.rx(cmd(3, 120, { command: 9 })); assert.equal(ackOf(h).status, 2);
  h.rx(cmd(4, 120, { expiresAt: UTC - 1 })); assert.equal(ackOf(h).status, 3); assert.equal(h.link.pollSeconds(), 600);
  h.link.onFrame(h.aead, h.frame(cmd(5, 120)), h.now += 100, false, 0); // no valid UTC: cannot prove it is fresh
  assert.equal(ackOf(h).status, 3); assert.equal(h.link.pollSeconds(), 600);
  assert.equal(h.link.lastCmdSeq, 5);
});

test('commands: retry with identical bytes returns the prior status and repeats no effect; different bytes under the same seq or an older seq are ignored', () => {
  const h = harness();
  h.rx(cmd(7, 300)); h.up(h.sample); h.up(h.sample);
  const writes = h.store.read(SR.CMD_STATE).buf.toString('hex');
  h.rx(cmd(7, 300)); // the retry (fresh txSeq): same bytes
  assert.equal(h.store.read(SR.CMD_STATE).buf.toString('hex'), writes);
  assert.deepEqual(ackOf(h), { type: 0x02, cmdSeq: 7, status: 0, appliedConfigVersion: 0 });
  assert.equal(h.rx(cmd(7, 200)), 'IGNORED'); assert.equal(h.link.pollSeconds(), 300);
  assert.equal(h.rx(cmd(6, 200)), 'IGNORED'); assert.equal(h.rx(cmd(7, 300, { expiresAt: UTC + 601 })), 'IGNORED');
  const h2 = harness(); h2.rx(cmd(8, 59)); h2.up(h2.sample); h2.rx(cmd(8, 59));
  assert.equal(ackOf(h2).status, 1); // a rejected command also re-acks its REJECTED status
});

test('commands: the dedupe state survives a reboot (same seq and bytes: prior status, no second effect)', () => {
  const h = harness();
  h.rx(cmd(11, 420)); assert.equal(h.link.pollSeconds(), 420);
  h.reboot();
  assert.equal(h.link.pollSeconds(), 420); assert.equal(h.link.lastCmdSeq, 11);
  assert.equal(h.up(h.sample).kind, 'TELEMETRY'); // the pending CMD_ACK was RAM only
  h.rx(cmd(11, 420));
  assert.deepEqual(ackOf(h), { type: 0x02, cmdSeq: 11, status: 0, appliedConfigVersion: 0 });
  assert.equal(h.link.pollSeconds(), 420);
  assert.equal(h.rx(cmd(10, 100)), 'IGNORED');
});

test('commands: CMD_ACK is attempted at most 2 times per operation (fresh txSeq each), then the collar defers to the normal poll', () => {
  const h = harness();
  h.rx(cmd(1, 120));
  const a = h.up(h.sample), b = h.up(h.sample), c = h.up(h.sample);
  assert.deepEqual([a.kind, b.kind, c.kind], ['CMD_ACK', 'CMD_ACK', 'TELEMETRY']);
  assert.notEqual(decodeUp(a.frame, h.aead).txSeq, decodeUp(b.frame, h.aead).txSeq);
  assert.deepEqual(decodeUp(a.frame, h.aead).p, decodeUp(b.frame, h.aead).p); // identical content
  h.rx(cmd(1, 120)); assert.equal(h.up(h.sample).kind, 'CMD_ACK'); // the base offered it again: a new operation, 2 more attempts
  // a command persisting failure: never applied, radio off
  const f = harness(); f.store.failWriteOf = SR.CMD_STATE;
  assert.equal(f.rx(cmd(1, 120)), 'STORE_FAULT'); assert.equal(f.link.pollSeconds(), 300); assert.equal(f.link.lastCmdSeq, 0); assert.equal(f.link.radioOk(), false);
});

test('uplink priority: CONFIG_ACK, CMD_ACK, CONFIG_PROGRESS, TELEMETRY, STATUS; never inside the RX window; budget refusal burns the txSeq of nothing', () => {
  const h = harness();
  h.install(ring(8, 3), 3); h.up(h.sample); // the install's own CONFIG_ACK
  h.rx({ type: 0x10, configVersion: 3, totalBytes: 76, fragmentCount: 1, blobCrc: 0 }); // BEGIN for the applied version: ACK(APPLIED) again
  h.rx(cmd(1, 120)); h.rx({ type: 0x10, configVersion: 4, totalBytes: 76, fragmentCount: 1, blobCrc: 0 });
  assert.deepEqual([h.up(h.sample).kind, h.up(h.sample).kind, h.up(h.sample).kind, h.up(h.sample).kind, h.up(h.sample).kind], ['CONFIG_ACK', 'CMD_ACK', 'CMD_ACK', 'CONFIG_PROGRESS', 'CONFIG_PROGRESS']);
  h.link.setInRxWindow(true); assert.equal(h.up(h.sample).frame, null); h.link.setInRxWindow(false);
  const full = new AirtimeBudget(); for (let i = 0; i < 100; i++) full.record(0, 534528);
  assert.equal(h.up(h.sample, false, full).frame, null);
  assert.equal(harness().up(null, false).kind, 'NONE'); assert.equal(harness().up(null, true).kind, 'STATUS');
});

// ---------------------------------------------------------------- queue
test('queue: sample identity (bootId, seq) is assigned once; oldest first; 24 h expiry; overflow drops the oldest and counts it; rollover keeps old ids', () => {
  const q = new TelemetryQueue(); q.init(5);
  const t = { fixTime: UTC, lat: 1, lon: 2, accuracyM: 5, batteryMv: 3900, flags: 3 };
  const a = q.push(t, 0), b = q.push(t, 1000);
  assert.deepEqual([a.sampleBootId, a.sampleSeq, b.sampleSeq], [5, 0, 1]);
  assert.equal(q.peekOldest().sampleSeq, 0);
  q.expire(86_399_000, true, UTC + 86_399); assert.equal(q.size(), 2);
  q.expire(86_400_000, false, 0); assert.equal(q.size(), 1); assert.equal(q.expired, 1); assert.equal(q.peekOldest().sampleSeq, 1);
  q.expire(86_401_000, false, 0); assert.equal(q.size(), 0);
  q.push(t, 0); q.expire(10, true, UTC + 86_400); assert.equal(q.size(), 0); // UTC age counts too when both are valid
  const f = new TelemetryQueue(); f.init(1);
  for (let i = 0; i < 1445; i++) f.push(t, i);
  assert.equal(f.size(), 1440); assert.equal(f.dropped, 5); assert.equal(f.peekOldest().sampleSeq, 5);
  const e = new TelemetryQueue(); e.init(0); e.nextSeq = 65536;
  assert.equal(e.push(t, 0), null); assert.equal(e.refused, 1);
  const link = harness().link; e.init(0); e.nextSeq = 65536;
  const old = e.e.length; assert.equal(old, 0);
  assert.equal(e.pushWithRollover(link, t, 0).sampleBootId, 2); // a NEW persisted id, not an old one reused (boot 1 + reserved 2)
});

test('BaseRadio: the downlink is a COMMAND or a config step, never a generic ack; an unknown or tampered uplink is rejected without a downlink', () => {
  const clock = { t: Date.parse('2026-12-14T10:00:00Z'), now() { return this.t; } };
  const http = { cache: new Map(), cfg: new Map(), outcomes: [], addOutcome(o) { this.outcomes.push(o); }, async receiveUl() {}, async fetchConfig() {} };
  const store = new MemStore(); SenderCounters.provision(store);
  const radio = new BaseRadio({ baseId: BASE, store, clock, http });
  radio.addCollar({ code: '00001001', collarId: COLLAR });
  const aead = new K.CcmAead(K.testKey(COLLAR, BASE));
  const up = (payload, seq) => K.sealFrame(aead, { type: payload.type, senderId: COLLAR, bootId: 1, txSeq: seq }, K.encodePayload(payload));
  const tel = { type: 1, sampleBootId: 1, sampleSeq: 0, fixTime: 1, lat: 1, lon: 1, accuracyM: 5, batteryMv: 3900, flags: 3 };
  const r0 = radio.onUplink(up(tel, 0)); assert.equal(r0.ok, true); assert.equal(r0.downlink, null); // nothing pending: silence
  assert.equal(radio.onUplink(up(tel, 0)).reason, 'DUPLICATE');
  const t = Buffer.from(up(tel, 1)); t[14] ^= 1; assert.equal(radio.onUplink(t).reason, 'BAD_MIC');
  assert.equal(radio.onUplink(up({ type: 0x12, configVersion: 1 }, 2)).reason, 'WRONG_DIRECTION'); // a base->collar type is never an uplink
  assert.equal(radio.onUplink(Buffer.alloc(30)).reason, 'BAD_HEADER');
  http.cache.set('00001001', { command: { seq: 5, type: 'SET_POLL_SECONDS', argument: 120, expiresAt: new Date(clock.now() + 600_000).toISOString() } });
  const r1 = radio.onUplink(up(tel, 3)); assert.equal(r1.downlink.type, 0x20);
  const d1 = K.openFrame(aead, r1.downlink.frame); assert.equal(d1.header.senderId, BASE); assert.equal(d1.header.type, 0x20);
  const r2 = radio.onUplink(up(tel, 4)); // the retry: same payload, fresh txSeq
  const d2 = K.openFrame(aead, r2.downlink.frame);
  assert.deepEqual(d1.pt, d2.pt); assert.equal(d2.header.txSeq, d1.header.txSeq + 1);
  const r3 = radio.onUplink(up({ type: 2, cmdSeq: 5, status: 1, appliedConfigVersion: 0 }, 5));
  assert.equal(r3.downlink, null); // acked: no more COMMAND
  assert.deepEqual(http.outcomes.map((o) => [o.kind, o.ackCmd, o.ackCmdStatus]), [['cmd', 5, 1]]);
  radio.onUplink(up({ type: 2, cmdSeq: 5, status: 1, appliedConfigVersion: 0 }, 6)); assert.equal(http.outcomes.length, 1); // the second attempt is the same outcome
  // expired at the base: never offered
  http.cache.set('00001001', { command: { seq: 6, type: 'SET_POLL_SECONDS', argument: 120, expiresAt: new Date(clock.now() - 1000).toISOString() } });
  assert.equal(radio.onUplink(up(tel, 7)).downlink, null);
});
