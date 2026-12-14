// End-to-end rehearsal of the bench with the EMULATED board (esp/emulator/collar-emulator.mjs) against the LOCAL bench server, in REAL time.
// Usage: node esp/bench/e2e-walk.mjs <events|timer> <out.json>
//   events: the new firmware (events enabled). timer: events disabled (the collar only follows the server's timer / cadence).
// The emulator refuses any URL that is not 127.0.0.1 / [::1]; this script never contacts anything else.
// Phases: stand at the start point until the server answers with a zone (the owner ran `bench.ps1 fence`), settle 20 s, walk north out of the fence
// at 1.4 m/s (border 30 m from the start), stand outside 30 s, walk back. Real wall-clock time; the server's clock is the PC's clock.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventCollar, WakeReason, wakeReasonName } from '../emulator/collar-emulator.mjs';

const mode = process.argv[2] === 'timer' ? 'timer' : 'events';
const outFile = process.argv[3] ?? 'e2e-result.json';
const here = dirname(fileURLToPath(import.meta.url));
const readState = () => JSON.parse(readFileSync(resolve(here, '..', 'local', 'bench-run', 'state.json'), 'utf8').replace(/^\uFEFF/, ''));   // read at the end: `fence` writes the account
const BASE = 'http://127.0.0.1:4000';
const CODE = '90000001';
const LAT0 = 43.65, LON0 = 51.157, M_LAT = 111195, M_LON = 111195 * Math.cos((LAT0 * Math.PI) / 180);
const BORDER_M = 30;

// the same guard the owner relies on: a non-local URL must be refused by the emulator itself
let refused = false;
try { new EventCollar({ baseUrl: 'http://192.168.1.50:4000', code: CODE, epochBaseMs: 0 }); } catch { refused = true; }
if (!refused) throw new Error('emulator accepted a non-local URL: stop');

const t0 = Date.now();
const collar = new EventCollar({ baseUrl: BASE, code: CODE, epochBaseMs: t0, eventsEnabled: mode === 'events', jitter: () => 0.5 });
collar.reset(0, 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let seed = 12345; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const noise = () => (rnd() + rnd() + rnd() - 1.5) * 1.2;

let phase = 'wait-for-fence', phaseAt = 0, y = 0, epochN = 0, nextEpoch = 0, crossAt = null, lastReturnAt = null;
const sends = [];
let redAt = null, redReplyMs = null;

async function main() {
  const maxMs = 12 * 60_000;
  for (let now = 0; now < maxMs; now = Date.now() - t0) {
    // phases
    if (phase === 'wait-for-fence' && sends.length && sends[sends.length - 1].zone && sends[sends.length - 1].zone !== 'UNKNOWN') { phase = 'settle'; phaseAt = now; console.log(`[e2e] fence seen at ${(now / 1000).toFixed(0)} s, settling 20 s`); }
    else if (phase === 'settle' && now - phaseAt >= 20_000) { phase = 'out'; phaseAt = now; console.log(`[e2e] walking out at ${(now / 1000).toFixed(0)} s`); }
    else if (phase === 'out' && y >= BORDER_M + 15) { phase = 'stand-out'; phaseAt = now; }
    else if (phase === 'stand-out' && now - phaseAt >= (mode === 'timer' ? 330_000 : 30_000)) { phase = 'back'; phaseAt = now; }
    else if (phase === 'back' && y <= 0) { phase = 'done'; phaseAt = now; }
    if (phase === 'done' && now - phaseAt > 20_000) break;
    if (phase === 'stand-out' && mode === 'timer' && redAt !== null) { phase = 'back'; phaseAt = now; }   // the point of the timer run is reached: stop waiting
    if (phase === 'out') y += 1.4 * 0.05; else if (phase === 'back') y -= 1.4 * 0.05;
    if (now >= nextEpoch) {
      nextEpoch = now - (now % 1000) + 1000;
      epochN++;
      if (crossAt === null && y > BORDER_M) crossAt = now;
      collar.gps({ valid: true, lat: LAT0 + (y + noise()) / M_LAT, lng: LON0 + noise() / M_LON, accuracy: 5, speedKmh: phase === 'out' || phase === 'back' ? 5 : 0.3, fixMs: now, epochId: epochN }, now, true);
    }
    const why = collar.due(now);
    if (why !== WakeReason.NONE) {
      const sentAt = Date.now() - t0;
      const out = await collar.send(sentAt, why, 300);
      const doneAt = Date.now() - t0;
      collar.finish(doneAt, out);
      const r = out.reply ?? {};
      const rec = { atS: +(sentAt / 1000).toFixed(2), why: wakeReasonName(why), status: out.status, accepted: out.accepted, zone: r.zone ?? null, inFence: r.inFence ?? null, nextInterval: r.nextInterval ?? null, requestMs: doneAt - sentAt, sound: !!r.sound, vibrate: !!r.vibrate, cue: out.cue ? { wanted: out.cue.wanted, verdict: out.cue.verdict } : null, y: +y.toFixed(1), phase };
      sends.push(rec);
      if (crossAt !== null && redAt === null && (r.zone === 'RED' || r.inFence === false)) { redAt = doneAt; redReplyMs = doneAt - crossAt; }
      console.log('[send]', JSON.stringify(rec));
    }
    await sleep(50);
  }
  // alerts through the API (the disposable owner of this bench)
  const state = readState();
  const login = await (await fetch(`${BASE}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: state.email, password: state.password }) })).json();
  const al = await (await fetch(`${BASE}/api/v1/alerts`, { headers: { authorization: `Bearer ${login.token}` } })).json();
  const items = Array.isArray(al) ? al : (al.items ?? []);
  const breaches = items.filter((a) => /GEOFENCE|BREACH/i.test(`${a.type ?? ''} ${a.kind ?? ''}`)).map((a) => ({ type: a.type, severity: a.severity, status: a.status, createdAt: a.createdAt ?? a.triggeredAt }));
  const result = { mode, crossAtS: crossAt === null ? null : +(crossAt / 1000).toFixed(2), firstRedReplyAfterCrossingMs: redReplyMs, sendsTotal: sends.length, breachAlerts: breaches, alertsTotal: items.length, sends, stats: collar.stats };
  writeFileSync(outFile, JSON.stringify(result, null, 1));
  console.log('[e2e] result', JSON.stringify({ mode, crossAtS: result.crossAtS, firstRedReplyAfterCrossingMs: redReplyMs, sends: sends.length, breachAlerts: breaches.length }));
}
main().catch((e) => { console.error('[e2e] failed:', e); process.exit(1); });
