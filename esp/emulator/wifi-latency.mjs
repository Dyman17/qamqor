// Virtual-time measurement: how long from a synthetic border crossing to the server's breach alert, for the Wi-Fi collar.
// Library only. The Jest scenario server/test/wifi-event-latency.spec.ts runs it against the real Nest code with in-memory
// Prisma on loopback (never a real database, never the production URL: EventCollar refuses anything but 127.0.0.1 / [::1]).
//
// What is measured and what is not:
//  - time is VIRTUAL: the collar's clock (millis) and the server's Date move together (callback setServerTime);
//  - the collar decision path is the same code as the firmware's (wake.mjs = port of esp/core/qc_wake.h, proven equal by wake.test.mjs);
//  - the request duration is a MODEL (`requestMs`, default 300 ms on a live connection, 1500 ms when the connection was closed by the
//    long pause: new TCP + TLS), half of it before the server sees the packet. Not measured; Wi-Fi association, DNS, Render cold start,
//    GNSS time-to-first-fix and phone notification are outside this number.
//  - the server's own processing is real code but loopback time, reported separately as wall-clock `serverMs`.
// Status: emulator only; nothing here has run on a board.

import { EventCollar, WakeReason, wakeReasonName } from './collar-emulator.mjs';

const KEEPALIVE_MAX_INTERVAL_SEC = 15;   // firmware: the connection is kept only if the next ping is no later than this
const M_PER_DEG_LAT = 111195;
export const BORDER_LAT = 43.655;        // north edge of the test polygon of the server specs
export const LON = 51.157;

/** Seeded PRNG (mulberry32) and a cheap normal variate. */
export function rng(seed) {
  let a = seed >>> 0;
  const u = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const n = () => (u() + u() + u() + u() - 2) * 1.732;   // ~N(0,1)
  return { u, n };
}

export const percentile = (xs, p) => {
  const a = [...xs].sort((x, y) => x - y);
  if (!a.length) return NaN;
  return a[Math.min(a.length - 1, Math.max(0, Math.ceil((p / 100) * a.length) - 1))];
};

const latOf = (yNorth) => BORDER_LAT + yNorth / M_PER_DEG_LAT;
const M_PER_DEG_LON = M_PER_DEG_LAT * Math.cos((BORDER_LAT * Math.PI) / 180);

/**
 * One animal, one collar, virtual time. `path(tMs)` gives the true northing in metres (border = 0, inside < 0).
 * Returns when `stopWhen()` is true or `maxMs` passed. Callbacks:
 *   setServerTime(wallMs)   move the server's clock
 *   breachCount()           number of GEOFENCE_BREACH alerts of this animal so far (sync)
 */
export async function simulate({
  baseUrl, code, path, maxMs, eventsEnabled, epochBaseMs, fetchImpl, setServerTime, breachCount, seed = 1,
  requestMs = (ctx) => (ctx.reused ? 300 : 1500), noiseM = 1.0, accuracyM = 5, gpsPeriodMs = 1000, stopOnBreach = true, wake = {},
  onSend = null, startDelayMs = 0, clockValidAfterMs = 0,
  pathEast = () => 0, biasM = 0, lostReplyP = 0, clockSkewMs = 0,
}) {
  const { u, n } = rng(seed);
  const rl = rng(seed * 7 + 3), rj = rng(seed * 13 + 5);
  // a lost reply: the server DID process the packet, the collar never sees the answer (and retries after its backoff)
  let lost = 0;
  // The server's authenticated time reaches the collar in the Date header (1 s resolution): modelled from the VIRTUAL server clock.
  let serverWallMs = 0;
  const withDate = async (...a) => {
    const r = await fetchImpl(...a);
    const text = await r.text();
    return { status: r.status, text: async () => text, headers: { get: (k) => (String(k).toLowerCase() === 'date' ? new Date(Math.floor(serverWallMs / 1000) * 1000).toUTCString() : r.headers.get(k)) } };
  };
  const fx = lostReplyP > 0 ? async (...a) => { const r = await withDate(...a); if (rl.u() < lostReplyP) { lost++; throw new Error('reply lost'); } return r; } : withDate;
  const collar = new EventCollar({ baseUrl, code, epochBaseMs, fetchImpl: fx, wake, eventsEnabled, jitter: () => rj.u(), clockSkewMs });
  collar.reset(0, startDelayMs);
  const sends = [];
  let inflight = null, lastIntervalSec = 0, now = 0, nextEpoch = 0, breachAtMs = null, serverMs = 0;
  // The network task SLEEPS: it looks at due() only when its deadline arrives or it was notified (xTaskNotifyGive), never every step. A submission
  // that moves the deadline earlier without a notification would be overslept here, exactly as on the board.
  let sleepUntil = 0, notified = true, wakeups = 0;
  const STEP = 50;
  for (; now <= maxMs; now += STEP) {
    if (now >= nextEpoch) {
      nextEpoch += gpsPeriodMs;
      const y = path(now) + biasM + n() * noiseM;
      const dy = path(now) - path(Math.max(0, now - 1000)), dx = pathEast(now) - pathEast(Math.max(0, now - 1000));
      const trueKmh = Math.hypot(dx, dy) * 3.6;                                        // m per 1 s -> km/h
      // the very speed the collar's scheduler gets is the one it puts in the body (EventCollar.send)
      collar.gps({ valid: true, lat: latOf(y), lng: LON + (pathEast(now) + n() * noiseM) / M_PER_DEG_LON, accuracy: accuracyM, speedKmh: trueKmh + Math.abs(n()) * 0.4, fixMs: now, epochId: 1 + Math.floor(now / gpsPeriodMs) }, now, now >= clockValidAfterMs);
      if (collar.takeNotify()) notified = true;
    }
    if (inflight && now >= inflight.doneAt) {
      collar.finish(now, inflight.out);
      notified = true;                                                              // the network task goes back to waitForSend() right after every attempt (the sketch loop), it does not keep a sleep computed before it
      lastIntervalSec = inflight.out.accepted ? inflight.out.waitSec : lastIntervalSec;
      inflight = null;
    }
    if (!inflight && (notified || now >= sleepUntil)) {
      notified = false; wakeups++;
      const why = collar.due(now);
      if (why === WakeReason.NONE) sleepUntil = now + Math.min(Math.max(collar.waitMs(now), 1), 3_600_000);
      else {
        const reused = lastIntervalSec > 0 && lastIntervalSec <= KEEPALIVE_MAX_INTERVAL_SEC && sends.length > 0 && sends[sends.length - 1].accepted;
        const dur = requestMs({ reused });
        // the server sees the packet after half of the request time
        const sentAt = now;
        serverWallMs = epochBaseMs + sentAt + Math.round(dur / 2);
        setServerTime(serverWallMs);
        const t0 = performance.now();
        const out = await collar.send(sentAt, why, dur);
        serverMs += performance.now() - t0;
        const rec = { at: out.sentAtMs, why: wakeReasonName(why), status: out.status, accepted: out.accepted, waitSec: out.waitSec, serverSeenAt: out.sentAtMs + Math.round(dur / 2), zone: out.reply?.zone ?? null, fixAgeMs: out.fixAgeMs, cue: out.cue, stale: out.stale, requestMs: dur };
        sends.push(rec);
        if (onSend) onSend(rec, out);
        inflight = { out, doneAt: out.sentAtMs + dur };
        if (breachAtMs === null && breachCount() > 0) { breachAtMs = rec.serverSeenAt; if (stopOnBreach) break; }
      }
    }
  }
  return { sends, breachAtMs, serverMs, stats: collar.stats, endMs: now, lostReplies: lost, wakeups };
}

/**
 * Crossing trials. The animal stands 60 m inside for a random time in [0, 300) s, then walks north at 1.4 m/s across the border.
 * Latency = server sees the packet that creates the breach alert (virtual) minus the instant the true position crosses the border.
 * `prepare(trial)` must reset the animal / alerts and return { epochBaseMs }.
 */
export async function runCrossingTrials({ trials, seed, eventsEnabled, makeEnv, speedMps = 1.4, standingMaxS = 300, startInsideM = 60, requestMs }) {
  const r = rng(seed);
  const rows = [];
  for (let i = 0; i < trials; i++) {
    const env = await makeEnv(i);
    const standMs = Math.round(r.u() * standingMaxS * 1000);
    const walkMs = (startInsideM / speedMps) * 1000;
    const crossMs = standMs + walkMs;
    const path = (t) => (t <= standMs ? -startInsideM : Math.min(40, -startInsideM + (speedMps * (t - standMs)) / 1000));
    const res = await simulate({
      ...env, path, maxMs: crossMs + 400_000, eventsEnabled, seed: seed * 1000 + i, requestMs,
    });
    rows.push({
      trial: i, standMs, crossMs, breachAtMs: res.breachAtMs,
      latencyMs: res.breachAtMs === null ? null : res.breachAtMs - crossMs,
      requests: res.sends.length, byReason: res.stats.byReason, failed: res.stats.failed, sameSecond: res.stats.sameSecond,
      statuses: [...new Set(res.sends.map((s) => s.status))], serverMs: res.serverMs,
      sends: res.sends.map((x) => ({ at: x.at, why: x.why, zone: x.zone, waitSec: x.waitSec, seen: x.serverSeenAt })),
    });
  }
  // Early detections (latency < 0: the noisy MEASURED position was outside before the true one crossed) are counted and listed separately and
  // are NOT part of p50 / p95 / max / mean: they are not a latency gain. Denominators are reported with every figure. Results of this synthetic
  // scenario (one speed, one noise level, one path) are NOT a general bound on detection time.
  const seen = rows.filter((x) => x.latencyMs !== null);
  const lat = seen.map((x) => x.latencyMs).filter((x) => x >= 0);
  const earlyRows = seen.filter((x) => x.latencyMs < 0);
  return {
    rows, trials: rows.length, missed: rows.length - seen.length, early: earlyRows.length, earliest: earlyRows.length ? Math.min(...earlyRows.map((x) => x.latencyMs)) : null,
    counted: lat.length,
    p50: lat.length ? percentile(lat, 50) : null, p95: lat.length ? percentile(lat, 95) : null, max: lat.length ? Math.max(...lat) : null, min: lat.length ? Math.min(...lat) : null,
    mean: lat.length ? lat.reduce((a, b) => a + b, 0) / lat.length : null,
    requestsPerTrialMean: rows.reduce((a, x) => a + x.requests, 0) / rows.length,
    sameSecond: rows.reduce((a, x) => a + x.sameSecond, 0),
  };
}

/** Steady state: `hours` of virtual grazing, requests counted. `path(tMs)` northing. Returns request counts by reason and per day. */
export async function runSteady({ hours, path, eventsEnabled, env, seed, requestMs, noiseM = 1.5, wake }) {
  const res = await simulate({ ...env, path, maxMs: hours * 3_600_000, eventsEnabled, seed, requestMs, stopOnBreach: false, noiseM, wake });
  const per = (x) => (x * 24) / hours;
  return {
    hours, requests: res.sends.length, perDay: per(res.sends.length), byReason: res.stats.byReason,
    failed: res.stats.failed, statuses: [...new Set(res.sends.map((s) => s.status))], sameSecond: res.stats.sameSecond,
    maxPerMinute: maxWindow(res.sends.map((s) => s.at), 60_000),
  };
}

function maxWindow(times, w) {
  let best = 0, j = 0;
  for (let i = 0; i < times.length; i++) {
    while (times[i] - times[j] >= w) j++;
    best = Math.max(best, i - j + 1);
  }
  return best;
}

/**
 * Scenario runner (review round 2). `build(r, i)` returns { path(tMs), pathEast?, crossMs, maxMs, noiseM, accuracyM, biasM, lostReplyP }, where crossMs is the instant
 * the TRUE position first crosses the border. Per trial: latency = the server sees the packet that raises the breach alert minus crossMs.
 *  - latency < 0 is an EARLY detection (GPS noise or bias put the measured position outside before the true one): counted and listed
 *    separately, never counted as a gain, and left out of p50 / p95 / max;
 *  - no breach alert before maxMs = MISSED (e.g. an excursion that ended before any packet saw it).
 */
export async function runScenario({ trials, seed, eventsEnabled, makeEnv, build, requestMs }) {
  const r = rng(seed);
  const rows = [];
  for (let i = 0; i < trials; i++) {
    const env = await makeEnv(i);
    const b = build(r, i);
    const res = await simulate({
      ...env, path: b.path, pathEast: b.pathEast, maxMs: b.maxMs, eventsEnabled, seed: seed * 1000 + i, requestMs,
      noiseM: b.noiseM ?? 1.0, accuracyM: b.accuracyM ?? 5, biasM: b.biasM ?? 0, lostReplyP: b.lostReplyP ?? 0,
    });
    rows.push({
      trial: i, crossMs: b.crossMs, latencyMs: res.breachAtMs === null ? null : res.breachAtMs - b.crossMs,
      requests: res.sends.length, failed: res.stats.failed, lostReplies: res.lostReplies, byReason: res.stats.byReason,
      statuses: [...new Set(res.sends.map((x) => x.status))],
      sends: res.sends.map((x) => ({ at: x.at, why: x.why, zone: x.zone, waitSec: x.waitSec, seen: x.serverSeenAt })),
    });
  }
  const seen = rows.filter((x) => x.latencyMs !== null);
  const late = seen.map((x) => x.latencyMs).filter((x) => x >= 0);
  return {
    trials: rows.length, missed: rows.length - seen.length, early: seen.filter((x) => x.latencyMs < 0).length,
    earliest: seen.length ? Math.min(...seen.map((x) => x.latencyMs)) : null,
    p50: late.length ? percentile(late, 50) : null, p95: late.length ? percentile(late, 95) : null, max: late.length ? Math.max(...late) : null,
    requestsMean: rows.reduce((a, x) => a + x.requests, 0) / rows.length, failed: rows.reduce((a, x) => a + x.failed, 0),
    lostReplies: rows.reduce((a, x) => a + x.lostReplies, 0), rows,
  };
}
