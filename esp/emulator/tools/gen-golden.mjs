// Regenerates esp/emulator/test-vectors/golden-cpp.json from the REAL esp/core codec.
//   node esp/emulator/tools/gen-golden.mjs        (needs g++; the C++ program is built into a temp directory, nothing is written to esp/core)
// The emulator's unit tests replay every case through the JavaScript codec and compare with these C++ results.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readdirSync } from 'node:fs';
import { buildScenarios } from './base-scenarios.mjs';

// --check: regenerate in memory and compare with the committed files (exit 1 on any difference); nothing is written.
const CHECK = process.argv.includes('--check');
let stale = 0;
const emit = (path, text) => {
  if (!CHECK) { writeFileSync(path, text); return; }
  const have = existsSync(path) ? readFileSync(path, 'utf8').replace(/\r\n/g, '\n') : null;
  if (have !== text) { stale++; console.error(`STALE: ${path} differs from a fresh generation (run node esp/emulator/tools/gen-golden.mjs)`); }
};
const here = dirname(fileURLToPath(import.meta.url));
const core = resolve(here, '..', '..', 'core');
const out = resolve(here, '..', 'test-vectors', 'golden-cpp.json');
const outBase = resolve(here, '..', 'test-vectors', 'golden-base.json');

let a = 12345;
const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const ri = (n) => Math.floor(rnd() * n);
const pick = (xs) => xs[ri(xs.length)];
const hex = (b) => Buffer.from(b).toString('hex');
const POOL = [0, 1, 2, 3, 4, 5, 0x08, 0x10, 0x18, 0x20, 0x80, 0xf8, 0xff, 0x40];

const LEN = { 1: 23, 2: 9, 0x10: 12, 0x12: 4, 0x13: 5, 0x14: 6, 0x15: 4, 0x20: 11, 0x21: 8 };
const TYPES = [1, 2, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x20, 0x21, 0x00, 0x03, 0x0f, 0x16, 0x22, 0xff];
const bytes = (n) => Buffer.from(Array.from({ length: n }, () => (rnd() < 0.5 ? pick(POOL) : ri(256))));

function payloadCases() {
  const cases = [];
  for (const type of TYPES) {
    for (let i = 0; i < 60; i++) {
      let len = type === 0x11 ? pick([7, 8, 20, 100, 234, 235, 6, 236, 1, 0, 40]) : (LEN[type] ?? ri(12));
      if (i % 6 === 5 && type !== 0x11) len += pick([-2, -1, 1, 2]);
      if (len < 0) len = 0;
      const b = bytes(len);
      if (type === 0x01 && len === 23 && i % 3 === 0) {
        b.writeInt32LE(pick([900000000, 900000001, -900000000, -900000001, 0, 123456789]), 10);
        b.writeInt32LE(pick([1800000000, 1800000001, -1800000000, -1800000001, 0, 1]), 14);
        b[22] = pick([0, 1, 2, 3, 4, 7, 8, 0x80]);
      }
      if (type === 0x11 && len >= 6) { b[5] = pick([0, 1, 2, 3, 4]); b[4] = ri(5); b.writeUInt32LE(ri(5), 0); }
      if (type === 0x10 && len === 12) { b[7] = pick([0, 0, 0, 1]); }
      if (type === 0x15 && len === 4 && i % 4 === 0) b.writeUInt32LE(pick([0, 1, 0xffffffff]), 0);
      cases.push({ type, hex: hex(b) });
    }
  }
  return cases;
}

function ringE7(n, kind) {
  const lat0 = pick([436500000, 511700000, -330000000, 0, 850000000, 849000000, -849999999]), lon0 = pick([511500000, 714500000, -1799000000, 1799000000, 0]);
  const v = [];
  for (let i = 0; i < n; i++) {
    const ang = (2 * Math.PI * i) / n;
    let r = (i % 2 ? 150000 : 250000) * (1 + (kind === 'wide' ? 40 : 0));
    if (kind === 'random') r = ri(2_000_000);
    const dl = kind === 'random' ? ri(4_000_000) - 2_000_000 : Math.round(r * Math.sin(ang)), dn = kind === 'random' ? ri(4_000_000) - 2_000_000 : Math.round(r * Math.cos(ang));
    v.push({ lat: Math.max(-1_000_000_000, Math.min(1_000_000_000, lat0 + dl)), lon: Math.max(-2_000_000_000, Math.min(2_000_000_000, lon0 + dn)) });
  }
  if (kind === 'dup' && n > 3) v[n - 1] = { ...v[0] };
  if (kind === 'line') for (let i = 0; i < n; i++) v[i] = { lat: lat0 + i * 1000, lon: lon0 + i * 2000 };
  if (kind === 'bowtie') { v.length = 0; v.push({ lat: lat0, lon: lon0 }, { lat: lat0 + 100000, lon: lon0 + 100000 }, { lat: lat0, lon: lon0 + 100000 }, { lat: lat0 + 100000, lon: lon0 }); }
  if (kind === 'touch') { v.length = 0; v.push({ lat: lat0, lon: lon0 }, { lat: lat0 + 200000, lon: lon0 }, { lat: lat0 + 200000, lon: lon0 + 200000 }, { lat: lat0 + 100000, lon: lon0 }, { lat: lat0, lon: lon0 + 200000 }); }
  return v;
}
function blobBytes(v, { version = 7, margin = 3, validUntil = 1900000000, flags = 1 } = {}) {
  const b = Buffer.alloc(12 + 8 * v.length);
  b.writeUInt32LE(version, 0); b[4] = v.length;
  v.forEach((p, i) => { b.writeInt32LE(p.lat, 5 + 8 * i); b.writeInt32LE(p.lon, 9 + 8 * i); });
  const t = 5 + 8 * v.length; b.writeUInt16LE(margin, t); b.writeUInt32LE(validUntil, t + 2); b[t + 6] = flags;
  return b;
}
function blobCases() {
  const cases = [];
  const vec = JSON.parse(readFileSync(join(core, 'tests', 'vectors', 'config-blobs.json'), 'utf8'));
  for (const c of vec.cases) cases.push({ hex: c.hex, source: `config-blobs.json:${c.name}` });
  const kinds = ['star', 'star', 'star', 'random', 'wide', 'dup', 'line', 'bowtie', 'touch'];
  for (let i = 0; i < 150; i++) {
    const kind = pick(kinds);
    const n = kind === 'bowtie' || kind === 'touch' ? 4 : kind === 'random' ? 3 + ri(8) : pick([3, 4, 5, 8, 17, 33, 63, 64]);
    let b = blobBytes(ringE7(n, kind), { flags: pick([0, 1, 2, 3, 4, 0x80, 1, 1]) });
    if (i % 9 === 0) b = b.subarray(0, b.length - 1);
    if (i % 11 === 0) b = Buffer.concat([b, Buffer.from([0])]);
    if (i % 13 === 0) b[4] = pick([0, 1, 2, 3, 65, 255]);
    cases.push({ hex: hex(b) });
  }
  cases.push({ hex: '' }, { hex: hex(Buffer.alloc(11)) }, { hex: hex(Buffer.alloc(525)) });
  return cases;
}

const payloads = payloadCases();
const blobs = blobCases();
const headers = Array.from({ length: 120 }, () => hex(bytes(pick([0, 5, 11, 12, 12, 13, 20])).map((x, i) => (i === 0 && rnd() < 0.8 ? 1 : i === 1 && rnd() < 0.7 ? pick(TYPES.slice(0, 10)) : x))));
const frames = Array.from({ length: 150 }, () => {
  const n = pick([0, 10, 20, 21, 22, 40, 255, 256, 30, 25, 100]);
  const b = bytes(n);
  if (n > 2) { b[0] = rnd() < 0.85 ? 1 : 0; b[1] = pick(TYPES.slice(0, 10).concat([0x30])); }
  if (n > 8 && rnd() < 0.8) b.fill(0, n - 8);
  return hex(b);
});
const replays = Array.from({ length: 40 }, () => {
  const toks = []; let boot = 1 + ri(2), seq = ri(70000) & 0xffff;
  for (let i = 0; i < 40; i++) {
    const r = rnd();
    if (r < 0.4) seq = (seq + 1) & 0xffff; else if (r < 0.55) seq = Math.max(0, seq - ri(40)); else if (r < 0.7) seq = Math.min(65535, seq + 20 + ri(60)); else if (r < 0.8) { /* repeat */ } else if (r < 0.9) boot = Math.max(0, boot + pick([-1, 0, 1, 2])); else seq = ri(65536);
    toks.push(`${boot}:${seq}`);
  }
  return toks.join(' ');
});
const budgets = [
  `10 ${Array.from({ length: 80 }, (_, i) => `${i * 1000}:${534528}`).join(' ')}`,
  `10 ${Array.from({ length: 150 }, (_, i) => `${i * 20000}:${pick([370688, 411648, 534528, 944128, 2295808])}`).join(' ')}`,
  `5 ${Array.from({ length: 60 }, (_, i) => `${i * 30000}:${534528}`).join(' ')}`,
  `10 0:36000000 1:1 3599999:1 3600000:1 3600001:36000000`,
];
const nSeal = payloads.filter((c) => LEN[c.type] === c.hex.length / 2 || c.type === 0x11).slice(0, 400);

const lines = [];
const add = (s) => { lines.push(s); return lines.length - 1; };
const idx = {
  payload: payloads.map((c) => add(`PAYLOAD ${c.type} ${c.hex}`)),
  header: headers.map((h) => add(`HEADER ${h || '00'}`)),
  blob: blobs.map((c) => add(`BLOB ${c.hex || '00'}`)),
  seal: nSeal.map((c) => { const s = [pick([0, 1, 0xffffffff, 0x01020304]), pick([0, 1, 7, 0xfffffffe]), pick([0, 1, 255, 256, 65535])]; c.seal = s; return add(`SEAL ${c.type} ${s.join(' ')} ${c.hex}`); }),
  open: frames.map((h) => add(`OPEN ${h || '00'}`)),
  air: Array.from({ length: 261 }, (_, i) => add(`AIR ${i}`)),
  frag: [], replay: replays.map((r) => add(`REPLAY ${r}`)), budget: budgets.map((b) => add(`BUDGET ${b}`)),
};
const fragIn = [];
for (const total of [0, 1, 40, 44, 228, 229, 230, 458, 459, 524, 525, 600]) for (let i = 0; i < 5; i++) { fragIn.push([total, i]); idx.frag.push(add(`FRAG ${total} ${i}`)); }

const tmp = mkdtempSync(join(tmpdir(), 'qc-golden-'));
try {
  const exe = join(tmp, 'golden.exe');
  const srcs = ['qc_lora.cpp', 'qc_crc32.cpp', 'qc_geofence.cpp'].map((f) => join(core, f));
  const cc = spawnSync('g++', ['-std=c++17', '-O1', `-I${core}`, join(here, 'golden.cpp'), ...srcs, '-o', exe], { encoding: 'utf8' });
  if (cc.status !== 0) { console.error(cc.stdout + cc.stderr); process.exit(2); }
  const ver = spawnSync('g++', ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0];
  const run = spawnSync(exe, [], { input: lines.join('\n') + '\n', encoding: 'utf8', maxBuffer: 1 << 26 });
  if (run.status !== 0) { console.error('golden.exe failed', run.status, run.stderr); process.exit(3); }
  const res = run.stdout.split(/\r?\n/).filter((l) => l.length);
  if (res.length !== lines.length) { console.error(`expected ${lines.length} answers, got ${res.length}`); process.exit(4); }
  const golden = {
    generator: 'esp/emulator/tools/gen-golden.mjs (links esp/core qc_lora.cpp, qc_crc32.cpp, qc_geofence.cpp)', compiler: ver,
    note: 'Expected values come from the real C++ core. The AEAD in the generator is an identity recorder: frame layout and nonce only, no crypto.',
    payload: payloads.map((c, i) => ({ type: c.type, hex: c.hex, expect: res[idx.payload[i]] })),
    header: headers.map((h, i) => ({ hex: h, expect: res[idx.header[i]] })),
    blob: blobs.map((c, i) => ({ hex: c.hex, ...(c.source && { source: c.source }), expect: res[idx.blob[i]] })),
    seal: nSeal.map((c, i) => ({ type: c.type, hex: c.hex, seal: c.seal, expect: res[idx.seal[i]] })),
    open: frames.map((h, i) => ({ hex: h, expect: res[idx.open[i]] })),
    air: idx.air.map((k, i) => ({ payloadLen: i, us: Number(res[k]) })),
    frag: fragIn.map(([total, i], k) => ({ total, index: i, expect: res[idx.frag[k]] })),
    replay: replays.map((r, i) => ({ seq: r, expect: res[idx.replay[i]] })),
    budget: budgets.map((b, i) => ({ args: b, expect: res[idx.budget[i]] })),
  };
  emit(out, JSON.stringify(golden));
  const count = (xs, f) => xs.filter(f).length;
  console.log(`${CHECK ? 'checked' : 'wrote'} ${out}: ${payloads.length} payloads (${count(golden.payload, (c) => c.expect !== 'bad')} accepted), ${blobs.length} blobs, ${nSeal.length} seals, ${frames.length} opens, ${replays.length} replay runs`);

  // ---- base-side transcripts (plan P4): JS BaseRadio vs C++ qc::BaseRadio, frame BYTES and decisions, fixed seed ----
  const BASE_SEED = 20261221;
  const baseExe = join(tmp, 'base-driver.exe');
  const coreSrcs = readdirSync(core).filter((f) => f.startsWith('qc_') && f.endsWith('.cpp')).map((f) => join(core, f));
  const bcc = spawnSync('g++', ['-std=c++17', '-O1', '-fno-exceptions', `-I${core}`, join(here, 'base-driver.cpp'), ...coreSrcs, '-static-libstdc++', '-static-libgcc', '-o', baseExe], { encoding: 'utf8' });
  if (bcc.status !== 0) { console.error(bcc.stdout + bcc.stderr); process.exit(5); }
  const scenarios = await buildScenarios(BASE_SEED);
  const outScen = [];
  let nOps = 0, nDiff = 0;
  for (const S of scenarios) {
    const r = spawnSync(baseExe, [], { input: S.ops.join('\n') + '\n', encoding: 'utf8', maxBuffer: 1 << 26 });
    if (r.status !== 0) { console.error('base-driver failed', S.name, r.status, r.stderr); process.exit(6); }
    const cpp = r.stdout.split(/\r?\n/).filter((l, i, a) => i < a.length - 1 || l.length).map((l) => l.replace(/\|/g, '\n'));
    if (cpp.length !== S.ops.length) { console.error(`${S.name}: expected ${S.ops.length} answers, got ${cpp.length}`); process.exit(7); }
    const jsDiff = {};
    S.results.forEach((js, i) => { if (js !== cpp[i]) jsDiff[i] = js; });
    const n = Object.keys(jsDiff).length;
    if (n && !S.allowDiff) {
      const i = Number(Object.keys(jsDiff)[0]);
      console.error(`PARITY FAILURE in scenario ${S.name} (${n} differing ops); first at op ${i}: ${S.ops[i].slice(0, 160)}\n  C++: ${cpp[i]}\n  JS : ${S.results[i]}`);
      process.exit(8);
    }
    if (S.allowDiff && !n) { console.error(`scenario ${S.name} is marked as an intended divergence but JS and C++ agree`); process.exit(9); }
    nOps += S.ops.length; nDiff += n;
    outScen.push({ name: S.name, intendedDivergence: S.allowDiff, ops: S.ops, expect: cpp, ...(n && { jsDiff }) });
  }
  emit(outBase, JSON.stringify({
    generator: 'esp/emulator/tools/gen-golden.mjs + base-scenarios.mjs (links esp/core qc_*.cpp through core/tests/base_script.h)', compiler: ver, seed: BASE_SEED,
    note: 'expect = answers of the real C++ qc::BaseRadio; jsDiff = what the JS emulator answers where it INTENTIONALLY differs (fail-closed replay record, plan 4.1 B12). The AEAD is a toy, see base-scenarios.mjs.',
    scenarios: outScen,
  }));
  console.log(`${CHECK ? 'checked' : 'wrote'} ${outBase}: ${outScen.length} scenarios, ${nOps} ops, ${nDiff} intended JS/C++ differences`);
} finally { rmSync(tmp, { recursive: true, force: true }); }
if (CHECK && stale) process.exit(1);
