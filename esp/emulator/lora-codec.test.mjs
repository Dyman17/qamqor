// node --test esp/emulator/   (Node 22, no dependencies)
// Codec tests: exact layouts, strict validation, same results as the C++ core (golden file generated from esp/core by tools/gen-golden.mjs),
// AES-128-CCM known answer (RFC 3610), airtime vectors from docs/architecture/lora-test-vectors.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as K from './lora-codec.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const golden = JSON.parse(readFileSync(join(here, 'test-vectors', 'golden-cpp.json'), 'utf8'));
const vectors = JSON.parse(readFileSync(join(here, '..', '..', 'docs', 'architecture', 'lora-test-vectors.json'), 'utf8'));
const blobVectors = JSON.parse(readFileSync(join(here, '..', 'core', 'tests', 'vectors', 'config-blobs.json'), 'utf8'));
const hex = (b) => Buffer.from(b).toString('hex');
const fromHex = (h) => Buffer.from(h, 'hex');

/** The recording identity AEAD of tools/golden.cpp: layout only, tag = 8 zero bytes. */
const idAead = () => {
  const a = {
    nonce: null,
    seal(n, aad, pt) { a.nonce = n; return { ct: Buffer.from(pt), tag: Buffer.alloc(8) }; },
    open(n, aad, ct, tag) { a.nonce = n; return tag.every((x) => x === 0) ? Buffer.from(ct) : null; },
  };
  return a;
};

test('golden: every payload decodes / rejects exactly like the C++ core, and re-encodes to the same bytes', () => {
  assert.ok(golden.payload.length > 900);
  let accepted = 0;
  for (const c of golden.payload) {
    const p = K.decodePayload(c.type, fromHex(c.hex));
    if (c.expect === 'bad') { assert.equal(p, null, `type ${c.type} ${c.hex} must be rejected`); continue; }
    assert.ok(p, `type ${c.type} ${c.hex} must be accepted`);
    accepted++;
    assert.equal(`ok ${hex(K.encodePayload(p))}`, c.expect, `re-encode of type ${c.type} ${c.hex}`);
  }
  assert.ok(accepted > 200);
});

test('golden: header decode, frame seal layout + nonce, frame open verdicts', () => {
  for (const c of golden.header) {
    const h = K.decodeHeader(fromHex(c.hex || '00'));
    assert.equal(h ? `ok ${hex(K.encodeHeader(h))}` : 'bad', c.expect, c.hex);
  }
  for (const c of golden.seal) {
    const a = idAead();
    const f = K.sealFrame(a, { version: 1, type: c.type, senderId: c.seal[0], bootId: c.seal[1], txSeq: c.seal[2] }, fromHex(c.hex));
    assert.equal(f ? `ok ${hex(f)} ${hex(a.nonce)}` : 'bad', c.expect, `${c.type} ${c.seal}`);
  }
  for (const c of golden.open) {
    const o = K.openFrame(idAead(), fromHex(c.hex || '00'));
    const got = o.result === 'OK' ? `OK ${o.header.type} ${o.header.senderId} ${o.header.bootId} ${o.header.txSeq} ${hex(o.pt)}` : o.result;
    assert.equal(got, c.expect, c.hex);
  }
});

test('golden: config blob parse verdicts (length, flags, geometry) match the C++ parser, incl. the server vectors', () => {
  const seen = new Set();
  for (const c of golden.blob) { const r = K.parseConfigBlob(fromHex(c.hex || '00')); assert.equal(r.status, c.expect, c.source ?? c.hex.slice(0, 40)); seen.add(r.status); }
  assert.deepEqual([...seen].sort(), ['FLAGS', 'GEOMETRY', 'LENGTH', 'OK']);
  for (const c of blobVectors.cases) {
    const bytes = fromHex(c.hex);
    assert.equal(K.crc32(bytes).toString(16).padStart(8, '0'), c.crc32, c.name);
  }
});

test('golden: airtime for every payload length, fragment arithmetic, replay window, rolling budget', () => {
  for (const c of golden.air) assert.equal(K.airtimeUs(c.payloadLen), c.us, `PL ${c.payloadLen}`);
  for (const c of golden.frag) assert.equal(`${K.fragmentCountFor(c.total)} ${K.fragmentOffset(c.index)} ${K.fragmentLen(c.total, c.index)} 0`, c.expect, `${c.total}/${c.index}`);
  for (const c of golden.replay) {
    const w = new K.ReplayWindow(); const out = [];
    for (const tok of c.seq.split(' ')) {
      const [boot, seq] = tok.split(':').map(Number);
      const v = w.check(boot, seq); out.push(v);
      if (v === 'ACCEPT' || v === 'ACCEPT_NEW_BOOT') w.commit(boot, seq);
    }
    assert.equal(`${out.join(',')},` + ' ' + hex(w.serialize()), c.expect);
  }
  for (const c of golden.budget) {
    const [pm, ...toks] = c.args.split(' '); const b = new K.AirtimeBudget(Number(pm)); let res = '', last = 0;
    for (const t of toks) { const [now, us] = t.split(':').map(Number); const ok = b.canTransmit(now, us); if (ok) b.record(now, us); res += ok ? '1' : '0'; last = now; }
    assert.equal(`${res} ${b.usedUs(last)}`, c.expect, c.args.slice(0, 30));
  }
});

test('all 10 message types have the exact little-endian layout of the protocol table', () => {
  const sz = (p) => K.encodePayload(p).length;
  const tel = { type: 1, sampleBootId: 0x01020304, sampleSeq: 0x0506, fixTime: 0x0708090a, lat: -123456789, lon: 987654321, accuracyM: 0x1112, batteryMv: 0x1314, flags: 7 };
  assert.equal(hex(K.encodePayload(tel)), '04030201' + '0605' + '0a090807' + 'eb32a4f8' /* -123456789 */ + 'b168de3a' /* 987654321 */ + '1211' + '1413' + '07');
  assert.equal(hex(K.encodePayload({ type: 2, cmdSeq: 0x0a0b0c0d, status: 3, appliedConfigVersion: 0x01020304 })), '0d0c0b0a' + '03' + '04030201');
  assert.equal(hex(K.encodePayload({ type: 0x10, configVersion: 0x11223344, totalBytes: 0x0204, fragmentCount: 3, blobCrc: 0xaabbccdd })), '44332211' + '0402' + '03' + '00' + 'ddccbbaa');
  assert.equal(hex(K.encodePayload({ type: 0x11, configVersion: 5, index: 1, count: 3, data: Buffer.from([9, 8, 7]) })), '05000000' + '01' + '03' + '090807');
  assert.equal(hex(K.encodePayload({ type: 0x12, configVersion: 6 })), '06000000');
  assert.equal(hex(K.encodePayload({ type: 0x13, configVersion: 7, status: 4 })), '07000000' + '04');
  assert.equal(hex(K.encodePayload({ type: 0x14, configVersion: 8, mask: 5, state: 1 })), '08000000' + '05' + '01');
  assert.equal(hex(K.encodePayload({ type: 0x15, configVersion: 9 })), '09000000');
  assert.equal(hex(K.encodePayload({ type: 0x20, cmdSeq: 1, command: 1, argument: 0x0258, expiresAt: 0x65000000 })), '01000000' + '01' + '5802' + '00000065');
  assert.equal(hex(K.encodePayload({ type: 0x21, configVersion: 2, lastCmdSeq: 3 })), '02000000' + '03000000');
  // frame sizes of docs/architecture/lora-test-vectors.json
  for (const f of vectors.frames) {
    const n = f.plaintextBytes;
    assert.equal(K.HEADER_LEN + n + K.MIC_LEN, f.frameBytes, f.type);
  }
  assert.equal(sz(tel) + 20, 43);
  assert.equal(K.encodeHeader({ type: 1, senderId: 0xa1b2c3d4, bootId: 5, txSeq: 0xfffe }).toString('hex'), '0101' + 'd4c3b2a1' + '05000000' + 'feff');
});

test('strict validation: reserved bits, enums, ranges, lengths and CONFIG_CLEAR version 0 are rejected', () => {
  const bad = (t, h) => assert.equal(K.decodePayload(t, fromHex(h)), null, `${t} ${h}`);
  bad(1, '00'.repeat(22) + '20'); bad(1, '00'.repeat(22) + '80'); bad(1, '00'.repeat(23).slice(0, 44)); // flags bits 5 and 7; short
  assert.notEqual(K.decodePayload(1, fromHex('00'.repeat(22) + '18')), null); // bits 3 and 4 are valid since D5
  const lat = Buffer.alloc(23); lat.writeInt32LE(900000001, 10); bad(1, hex(lat));
  const lon = Buffer.alloc(23); lon.writeInt32LE(-1800000001, 14); bad(1, hex(lon));
  bad(2, '0000000004' + '00000000'); // status 4
  bad(0x10, '00'.repeat(7) + '01' + '00'.repeat(4)); // reserved byte != 0
  bad(0x11, '00'.repeat(4) + '00' + '04' + '00'); // count 4 > 3
  bad(0x11, '00'.repeat(4) + '03' + '03' + '00'); // index >= count
  bad(0x11, '00'.repeat(4) + '00' + '01'); // no data
  bad(0x11, '00'.repeat(4) + '00' + '01' + '00'.repeat(230)); // data > 229
  bad(0x13, '0100000005'); bad(0x14, '010000' + '0008'.padEnd(6, '0')); bad(0x14, '0100000000' + '02');
  bad(0x15, '00000000'); bad(0x15, '010000'); bad(0x15, '0100000000');
  bad(0x12, '0100'); bad(0x21, '00'.repeat(7)); bad(0x20, '00'.repeat(10)); bad(0x03, '00'); bad(0x16, '00000001');
  assert.equal(K.directionOf(0x15), 1); assert.equal(K.directionOf(0x14), 0); assert.equal(K.directionOf(0x30), 0xff);
  // header: version, type, length
  assert.equal(K.decodeHeader(fromHex('0201' + '00'.repeat(10))), null);
  assert.equal(K.decodeHeader(fromHex('0116' + '00'.repeat(10))), null);
  assert.equal(K.decodeHeader(fromHex('0101' + '00'.repeat(9))), null);
  // encode refuses out-of-range values instead of truncating
  assert.equal(K.encodePayload({ type: 0x13, configVersion: 2 ** 32, status: 0 }), null);
  assert.equal(K.encodePayload({ type: 0x14, configVersion: 1, mask: 8, state: 0 }), null);
  assert.equal(K.encodePayload({ type: 0x15, configVersion: 0 }), null);
  assert.equal(K.encodePayload({ type: 0x11, configVersion: 1, index: 0, count: 1, data: Buffer.alloc(230) }), null);
});

test('AES-128-CCM: RFC 3610 packet vector 1 (nonce 13, tag 8) and tamper detection with the 12-byte header as AAD', () => {
  const aead = new K.CcmAead(fromHex('C0C1C2C3C4C5C6C7C8C9CACBCCCDCECF'));
  const nonce = fromHex('00000003020100A0A1A2A3A4A5'), aad = fromHex('0001020304050607'), pt = fromHex('08090A0B0C0D0E0F101112131415161718191A1B1C1D1E');
  const { ct, tag } = aead.seal(nonce, aad, pt);
  assert.equal(hex(ct) + hex(tag), '588c979a61c663d2f066d0c2c0f98980' + '6d5f6b61dac384' + '17e8d12cfdf926e0');
  assert.deepEqual(aead.open(nonce, aad, ct, tag), pt);
  assert.equal(aead.open(nonce, fromHex('0001020304050606'), ct, tag), null);
  assert.equal(aead.open(Buffer.concat([nonce.subarray(0, 12), Buffer.from([1])]), aad, ct, tag), null);

  const key = K.testKey(1001, 0xba5e0001);
  assert.equal(key.length, 16);
  assert.notDeepEqual(key, K.testKey(1002, 0xba5e0001)); // unique per collar/base pair
  const a = new K.CcmAead(key);
  const plain = K.encodePayload({ type: 1, sampleBootId: 1, sampleSeq: 2, fixTime: 3, lat: 436500000, lon: 511500000, accuracyM: 5, batteryMv: 3900, flags: 3 });
  const f = K.sealFrame(a, { type: 1, senderId: 1001, bootId: 9, txSeq: 4 }, plain);
  assert.equal(f.length, 43);
  assert.equal(K.buildNonce(1001, 9, 4, 0).toString('hex'), 'e9030000' + '09000000' + '0400' + '00' + '0000');
  const o = K.openFrame(a, f); assert.equal(o.result, 'OK'); assert.deepEqual(o.pt, plain);
  for (const i of [0, 1, 5, 11, 12, 20, f.length - 1]) { const t = Buffer.from(f); t[i] ^= 1; assert.notEqual(K.openFrame(a, t).result, 'OK', `bit flip at ${i}`); }
  assert.equal(K.openFrame(new K.CcmAead(K.testKey(1002, 0xba5e0001)), f).result, 'BAD_MIC');
  // base->collar uses direction 1 in the nonce: the same (sender, boot, seq) in the two directions never shares a nonce
  assert.notDeepEqual(K.buildNonce(7, 1, 1, 0), K.buildNonce(7, 1, 1, 1));
});

test('airtime: 43 B telemetry = 534.528 ms and every vector of lora-test-vectors.json', () => {
  assert.equal(K.airtimeUs(43), 534528);
  assert.equal(K.airtimeUsForPlaintext(23), 534528);
  for (const [bytes, ms] of Object.entries(vectors.configTransferAirtime.frameToaMs)) assert.equal(K.airtimeUs(Number(bytes)), Math.round(ms * 1000), `${bytes} B`);
  const down = [32, 255, 255, 92, 24].reduce((s, n) => s + K.airtimeUs(n), 0);
  assert.equal(down, Math.round(vectors.configTransferAirtime.baseDownlinkTotalMs * 1000));
  assert.equal(vectors.cadenceAirtime.toaMs, 534.528);
  assert.equal(K.airtimeUs(255), 2295808); // longer than the 2 s RX1 preamble timeout
});

test('config blob: max 524 bytes, 229-byte chunks (229/229/66), atomic geometry validation', () => {
  const ring = Array.from({ length: 64 }, (_, i) => { const a = (2 * Math.PI * i) / 64; return { lat: 436500000 + Math.round(200000 * Math.sin(a)), lon: 511500000 + Math.round(300000 * Math.cos(a)) }; });
  const blob = K.buildConfigBlob({ version: 3, vertices: ring, boundaryMarginM: 3, validUntil: 1900000000, policyFlags: 1 });
  assert.equal(blob.length, 524); assert.equal(K.MAX_BLOB, 524);
  assert.deepEqual([0, 1, 2].map((i) => K.fragmentLen(524, i)), [229, 229, 66]);
  assert.equal(K.fragmentCountFor(524), 3); assert.equal(K.fragmentLen(524, 3), 0);
  assert.equal(K.parseConfigBlob(blob).status, 'OK');
  assert.equal(K.buildConfigBlob({ version: 3, vertices: [...ring, ring[0]], boundaryMarginM: 0, validUntil: 1, policyFlags: 0 }), null); // 65 vertices
  const bowtie = [{ lat: 0, lon: 0 }, { lat: 100000, lon: 100000 }, { lat: 0, lon: 100000 }, { lat: 100000, lon: 0 }];
  assert.equal(K.parseConfigBlob(K.buildConfigBlob({ version: 1, vertices: bowtie, boundaryMarginM: 0, validUntil: 1, policyFlags: 0 })).status, 'GEOMETRY');
  assert.equal(K.parseConfigBlob(blob.subarray(0, 523)).status, 'LENGTH');
  const flags = Buffer.from(blob); flags[flags.length - 1] = 4; assert.equal(K.parseConfigBlob(flags).status, 'FLAGS');
  assert.equal(K.blobProtectionAvailable({ validUntil: 0 }, true, 5), false); // validUntil 0 = already expired
  assert.equal(K.blobProtectionAvailable({ validUntil: 10 }, false, 5), false);
  assert.equal(K.blobProtectionAvailable({ validUntil: 10 }, true, 10), true);
});

test('replay window: 32 frames, duplicates, too old, boot rollback; serialisation round trip', () => {
  const w = new K.ReplayWindow();
  assert.equal(w.check(5, 100), 'ACCEPT_NEW_BOOT'); w.commit(5, 100);
  assert.equal(w.check(5, 100), 'DUPLICATE');
  assert.equal(w.check(5, 69), 'ACCEPT'); assert.equal(w.check(5, 68), 'TOO_OLD'); // window 32: 100 - 31 is the oldest
  w.commit(5, 69); assert.equal(w.check(5, 69), 'DUPLICATE');
  assert.equal(w.check(4, 500), 'BOOT_ROLLBACK'); assert.equal(w.check(6, 0), 'ACCEPT_NEW_BOOT');
  const w2 = new K.ReplayWindow(); assert.equal(w2.deserialize(w.serialize()), true); assert.equal(w2.check(5, 69), 'DUPLICATE');
  assert.equal(new K.ReplayWindow().deserialize(Buffer.from('0100000000000000000001', 'hex')), false); // have without the bit for `high`
});

test('rolling airtime budget: 36 s per hour, lost frames count, 43 B frames fit 67 times', () => {
  const b = new K.AirtimeBudget();
  assert.equal(b.limitUs(), 36_000_000);
  let n = 0;
  while (b.canTransmit(n * 1000, 534528)) { b.record(n * 1000, 534528); n++; }
  assert.equal(n, 67);
  assert.equal(b.canTransmit(3_599_999, 534528), false);
  assert.equal(b.canTransmit(3_600_000 + 1000, 534528), true); // the first frame left the window
  const r = new K.AirtimeBudget(); r.startAfterReboot(0);
  assert.equal(r.usedUs(10), 29_000_000); // all but 7 s is pre-charged after a reboot (the hour before is unknown); decays an hour after boot
  assert.equal(r.canTransmit(10, 7_000_000), true);
  assert.equal(r.canTransmit(10, 7_000_001), false);
  assert.equal(r.usedUs(3_600_000), 0);
});
