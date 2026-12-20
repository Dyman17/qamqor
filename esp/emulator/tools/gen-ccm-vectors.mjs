// Generates esp/emulator/test-vectors/ccm-kat.json: AES-128-CCM known-answer vectors made with the EMULATOR's own crypto
// (lora-codec.mjs: CcmAead over node:crypto 'aes-128-ccm', nonce 13, AAD, MIC 8) in the exact Qamqor sizes.
//   node esp/emulator/tools/gen-ccm-vectors.mjs           write the file
//   node esp/emulator/tools/gen-ccm-vectors.mjs --check   fail if the committed file differs from what this script makes
// ALL KEYS HERE ARE OBVIOUSLY FAKE TEST PATTERNS (00 01 02 ..., a0 a1 ...). They are not secrets and are never used outside tests.
// Deterministic: no randomness other than the seeded generator below.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CcmAead, buildNonce, sealFrame, directionOf, MIC_LEN } from '../lora-codec.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, '..', 'test-vectors', 'ccm-kat.json');
const hex = (b) => Buffer.from(b).toString('hex');
const fromHex = (h) => Buffer.from(h, 'hex');

let s = 0x1234abcd;
const rnd = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const ri = (n) => Math.floor(rnd() * n);
const bytes = (n) => Buffer.from(Array.from({ length: n }, () => ri(256)));
const patternKey = (base) => Buffer.from(Array.from({ length: 16 }, (_, i) => (base + i) & 0xff));

function one(name, key, nonce, aad, pt) {
  const { ct, tag } = new CcmAead(key).seal(nonce, aad, pt);
  return { name, key: hex(key), nonce: hex(nonce), aad: hex(aad), pt: hex(pt), ct: hex(ct), tag: hex(tag) };
}

// 1. Built-in boot self-test vectors (their bytes are also compiled into esp/fw/src/app/selftest.cpp; a fw test compares them).
const rfc = one('rfc3610-packet-vector-1', patternKey(0xc0), fromHex('00000003020100a0a1a2a3a4a5'),
  Buffer.from(Array.from({ length: 8 }, (_, i) => i)), Buffer.from(Array.from({ length: 23 }, (_, i) => 8 + i)));
const qamqor = one('qamqor-format', patternKey(0x00), buildNonce(0x01020304, 5, 7, 1),
  Buffer.from('010100000000000000000000', 'hex'), Buffer.from(Array.from({ length: 23 }, (_, i) => 0x40 + i)));
// RFC 3610 section 8, packet vector 1, written out in the RFC: ciphertext and 8-byte MIC.
const RFC_CT = '588c979a61c663d2f066d0c2c0f989806d5f6b61dac384';
const RFC_TAG = '17e8d12cfdf926e0';
if (rfc.ct !== RFC_CT || rfc.tag !== RFC_TAG) throw new Error('node:crypto disagrees with RFC 3610 packet vector 1');

// 2. Every plaintext length 0..243 (the largest Qamqor payload), AAD = 12 bytes.
const cases = [];
for (let len = 0; len <= 243; len++) {
  cases.push(one(`len-${len}`, patternKey(0xa0 + (len & 0x3f)), buildNonce(ri(0x100000000), ri(0x100000000), ri(0x10000), ri(2)), bytes(12), bytes(len)));
}
// 3. Other AAD lengths (the adapter must not assume 12).
for (const al of [0, 1, 8, 11, 13, 16, 31, 32, 40]) cases.push(one(`aad-${al}`, patternKey(0x30 + al), buildNonce(al, al, al, 1), bytes(al), bytes(23)));

// 4. Whole frames produced by the emulator codec (sealFrame): header as AAD, payload encrypted, MIC appended.
const frames = [];
const TYPES = [0x01, 0x02, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x20, 0x21];
for (let i = 0; i < 60; i++) {
  const type = TYPES[i % TYPES.length];
  const key = patternKey(0x80 + i);
  const h = { version: 1, type, senderId: ri(0x100000000), bootId: ri(0x100000000), txSeq: ri(0x10000) };
  const pt = bytes(1 + ri(type === 0x11 ? 234 : 30));
  const frame = sealFrame(new CcmAead(key), h, pt);
  if (!frame) throw new Error('sealFrame refused');
  frames.push({ name: `frame-${i}`, key: hex(key), type, senderId: h.senderId, bootId: h.bootId, txSeq: h.txSeq, direction: directionOf(type), pt: hex(pt), frame: hex(frame) });
}

const doc = {
  generator: 'esp/emulator/tools/gen-ccm-vectors.mjs (node:crypto aes-128-ccm via esp/emulator/lora-codec.mjs CcmAead)',
  note: 'All keys are fake test patterns, not secrets. nonce 13 bytes, MIC 8 bytes. rfc3610-packet-vector-1 equals RFC 3610 section 8 packet vector 1.',
  micLen: MIC_LEN,
  builtin: [rfc, qamqor],
  cases,
  frames,
};
const text = JSON.stringify(doc, null, 1) + '\n';
if (process.argv.includes('--check')) {
  let cur = ''; try { cur = readFileSync(out, 'utf8'); } catch { /* missing */ }
  if (cur.replace(/\r\n/g, '\n') !== text) { console.error('ccm-kat.json is out of date: run node esp/emulator/tools/gen-ccm-vectors.mjs'); process.exit(1); }
  console.log(`ccm-kat.json up to date (${cases.length} cases, ${frames.length} frames)`);
} else {
  writeFileSync(out, text);
  console.log(`wrote ${out}: ${cases.length} cases, ${frames.length} frames`);
}
