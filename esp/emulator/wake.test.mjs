// node --test esp/emulator/wake.test.mjs
// Parity: seeded random operation scripts give the same answers from the JavaScript port (wake.mjs) and from the REAL
// esp/core/qc_wake.h (compiled with g++ from tools/wake-driver.cpp into a temp directory). Skipped, not passed, without g++.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WakeScheduler, WakeReason } from './wake.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const gpp = spawnSync('g++', ['--version'], { encoding: 'utf8' });
const haveGpp = gpp.status === 0;

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const e7 = (deg) => Math.round(deg * 1e7);
const LAT0 = 436500000, LON0 = 511570000;

/** A random but plausible session: walking animal, GPS epochs, sends, replies, failures, wraparound start. */
function script(seed) {
  const r = rng(seed);
  const ri = (n) => Math.floor(r() * n);
  const lines = [];
  let now = [1000, 0xffffffff - 40000, 0x7fffffff - 20000, 0xffffff00][seed % 4] >>> 0;
  lines.push(`R ${now} ${ri(2) ? 0 : 5000}`);
  let x = -150 + ri(120), y = 0, vx = (r() - 0.3) * 2.5, vy = (r() - 0.5);
  let epoch = now, inflight = null, epochSeq = 1000, gen = 0;
  const posE7 = () => [LAT0 + Math.round(y / 0.0111319), LON0 + Math.round(x / (0.0111319 * Math.cos(43.65 * Math.PI / 180)))];
  let clock = ri(5) ? 1 : 0;
  for (let i = 0; i < 700; i++) {
    const dt = [50, 100, 250, 1000][ri(4)];
    now = (now + dt) >>> 0;
    x += vx * dt / 1000; y += vy * dt / 1000;
    if (ri(200) === 0) { vx = (r() - 0.4) * 3; vy = (r() - 0.5) * 2; }
    if (ri(400) === 0) clock = 1 - clock;
    if (((now - epoch) | 0) >= 1000) {
      epoch = now;
      let [lat, lon] = posE7();
      let valid = ri(12) ? 1 : 0, acc = [3, 5, 8, 20, 36, 60][ri(6)];
      if (ri(40) === 0) lat += ri(2) ? 40000 : -40000;                 // wild fix
      const fixMs = ri(30) === 0 ? (now - 4000) >>> 0 : now;          // stale epoch
      const known = ri(3) === 0 ? 0 : 1;
      const epochId = !known ? 0 : ri(2) ? epochSeq : epochSeq++ + 1;                   // sometimes the same receiver epoch again (RMC + GGA)
      lines.push(`F ${now} ${valid} ${lat} ${lon} ${acc} ${fixMs} ${clock} ${[0, 0.4, 1.9, 2, 3.5, 5][ri(6)]} ${known} ${ri(40) === 0 ? 0 : epochId}`);
    }
    if (inflight && ((now - inflight.at) | 0) >= 0) {
      const how = ri(10);
      if (how === 0) lines.push(`X ${now} ${[2, 4, 60, 300, 3600][ri(5)]} ${ri(2) ? ri(1500) : 0} ${[0, 1, 2][ri(3)]} ${inflight.gen}`);
      else {
        const [lat, lon] = inflight.pos;
        const had = ri(8) ? 1 : 0, known = ri(6) ? 1 : 0, dist = (r() * (ri(2) ? 200 : 45)).toFixed(1);
        lines.push(`P ${now} ${had} ${lat} ${lon} ${had ? [5, 12, 999][ri(3)] : 999} ${known} ${dist} ${ri(4) === 0 ? 1 : 0} ${[1, 5, 5, 30, 300][ri(5)]} ${ri(4) === 0 ? [0, 12, 18, 60][ri(4)] : 0} ${ri(3) === 0 ? ri(900) : 0} ${ri(12) === 0 ? 0 : 1} ${ri(15) === 0 ? 1 : 0} ${ri(3) === 0 ? [20, 47, 90][ri(3)] : 0}`);
      }
      inflight = null;
    }
    lines.push(`D ${now}`);
    if (!inflight && ri(3) === 0) {
      lines.push(`S ${now} ${[1, 2, 3, 4, 5][ri(5)]}`);
      inflight = { at: (now + 100 + ri(900)) >>> 0, pos: posE7(), gen };
    }
    if (ri(40) === 0) { lines.push(`W ${now}`); gen++; }
    if (ri(50) === 0) { lines.push('L'); gen++; }
    if (ri(80) === 0) lines.push(`E ${now}`);
    if (ri(60) === 0) lines.push(`A ${now}`);
    if (ri(30) === 0) lines.push(`B ${now}`);
    if (ri(25) === 0) lines.push('Q');
  }
  return lines;
}

function runJs(lines) {
  const s = new WakeScheduler();
  const out = [];
  for (const l of lines) {
    const p = l.split(' ');
    const n = (k) => Number(p[k]);
    switch (p[0]) {
      case 'R': s.reset(n(1), n(2)); break;
      case 'F': out.push((() => { const r = s.onFix({ valid: n(2) !== 0, latE7: n(3), lonE7: n(4), accuracyM: n(5), fixMs: n(6), speedKmh: n(8), epochKnown: n(9) !== 0, epochId: n(10) }, n(1), n(7) !== 0); return `F ${r} ${s.takeNotify() ? 1 : 0}`; })()); break;
      case 'D': out.push(`D ${s.due(n(1))} ${s.waitMs(n(1))}`); break;
      case 'S': s.onSendStart(n(1), n(2)); break;
      case 'P': out.push(`P ${s.onReply(n(1), { hadPosition: n(2) !== 0, latE7: n(3), lonE7: n(4), accuracyM: n(5), distanceKnown: n(6) !== 0, distanceM: n(7), outside: n(8) !== 0, protectSec: n(10), protectJitterMs: n(11), policyV2: n(12) !== 0, clockBlocked: n(13) !== 0, priorityPaceSec: n(14) }, n(9))}`); break;
      case 'X': s.onFailure(n(1), n(2), n(3), n(4), n(5)); break;
      case 'A': out.push(`A ${s.requestReassess(n(1))}`); break;
      case 'W': s.onLinkUp(n(1)); break;
      case 'L': s.onLinkDown(); break;
      case 'E': s.expedite(n(1)); break;
      case 'B': { const b = s.body(n(1)); out.push(`B ${b.hasPosition ? 1 : 0} ${b.latE7} ${b.lonE7} ${b.accuracyM.toFixed(3)} ${b.speedKmh.toFixed(3)} ${b.fresh ? 1 : 0}`); break; }
      case 'Q': out.push(`Q ${s.pending()} ${s.healthy ? 1 : 0} ${s.referenceUsable() ? 1 : 0} ${s.creditMs()} ${s.protective() ? 1 : 0} ${s.droppedEvents()} ${s.capable() ? 1 : 0} ${s.lostOutstanding() ? 1 : 0} ${s.pendingPriority() ? 1 : 0} ${s.linkGen()}`); break;
    }
  }
  return out;
}

test('JavaScript port equals the real qc_wake.h on 200 random sessions', { skip: !haveGpp && 'g++ not available' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'qc-wake-'));
  try {
    const exe = join(dir, 'wake-driver.exe');
    const cc = spawnSync('g++', ['-std=c++17', '-O1', '-Wall', '-Wextra', '-fno-exceptions', join(here, 'tools', 'wake-driver.cpp'), '-o', exe], { encoding: 'utf8' });
    assert.equal(cc.status, 0, cc.stderr);
    let events = 0, sendsDue = 0, compared = 0, protect = 0, dropped = 0, bodies = 0, oldServer = 0, lostOut = 0, reassess = 0, notified = 0, prio = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const lines = script(seed);
      const run = spawnSync(exe, [], { input: lines.join('\n') + '\n', encoding: 'utf8', maxBuffer: 1 << 26 });
      assert.equal(run.status, 0, `driver failed on seed ${seed}`);
      const cpp = run.stdout.trim().split(/\r?\n/);
      const js = runJs(lines);
      assert.equal(js.length, cpp.length, `seed ${seed}: answer count`);
      for (let i = 0; i < js.length; i++) {
        if (js[i] !== cpp[i]) assert.fail(`seed ${seed}, answer ${i}: JS "${js[i]}" vs C++ "${cpp[i]}"`);
        compared++;
        if (js[i].startsWith('F ') && js[i] !== 'F 0') events++;
        if (js[i].startsWith('D ') && !js[i].startsWith('D 0')) sendsDue++;
        if (js[i].startsWith('D 5 ')) protect++;
        if (js[i].startsWith('B 1')) bodies++;
        if (js[i].startsWith('Q ')) { const q = js[i].split(' '); if (q[7] === '0') oldServer++; if (q[8] === '1') lostOut++; if (q[9] === '1') prio++; }
        if (js[i].startsWith('A ') && js[i] !== 'A 0') reassess++;
        if (js[i].startsWith('F ') && js[i].endsWith(' 1')) notified++;
        if (js[i].startsWith('Q ') && Number(js[i].split(' ')[6]) > 0) dropped++;
      }
    }
    assert.ok(compared > 50000, `compared ${compared}`);
    assert.ok(events > 100, `too few event raises (${events}) for the comparison to mean anything`);
    assert.ok(protect > 8, `too few protective-timer answers (${protect})`);
    assert.ok(dropped > 5, `too few dropped-event states (${dropped})`);
    assert.ok(oldServer > 3 && lostOut > 3 && reassess > 20 && notified > 100 && prio > 3, `coverage: oldServer ${oldServer}, lostOut ${lostOut}, reassess ${reassess}, notified ${notified}, prio ${prio}`);
    assert.ok(bodies > 100, `too few body answers (${bodies})`);
    assert.ok(sendsDue > 1000, `too few due answers (${sendsDue})`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('constants of the port are the defaults of WakeConfig', () => {
  const s = new WakeScheduler();
  assert.deepEqual(s.c, { minStepM: 3, minStepStillM: 15, stillNoiseFactor: 1.5, movingKmh: 2, minStepOutsideM: 15, marginM: 10, maxAccuracyM: 35, maxFixAgeMs: 3000, lostDebounceMs: 5000, maxSpeedMps: 8, maxQuarantine: 3, minSpacingMs: 1000, bucketCapacity: 10, bucketRefillMs: 12000, protectMs: 5000, eventsEnabled: true, cueMaxAgeMs: 5000, urgentMs: 2000, cueLineNearM: 5, cueLineFarM: 20, cueEscapeM: 100, cueEscapeKmh: 15 });
  assert.equal(WakeReason.MOVED, 3);
});
