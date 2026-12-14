import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { WakeReason, WakeScheduler, wakeReasonName, nextStamp, clockResync, parseHttpDate, cueVerdict, cueInputFor, DEFAULT_WAKE_CONFIG } from './wake.mjs';
const elapsed = (a, b) => (a - b) >>> 0;

const TELEMETRY_PATH = '/api/v1/device/telemetry';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]']);
const MAX_TIMER_MS = 2_147_483_647;

async function sleepFor(ms) {
  // Node would turn an oversized timer into a 1 ms delay.
  for (let remaining = ms; remaining > 0; remaining -= MAX_TIMER_MS) {
    await delay(Math.min(remaining, MAX_TIMER_MS));
  }
}

export class CollarEmulator {
  #endpoint;
  #code;
  #fetch;
  #now;
  #sleep;
  #lastReply = null;
  #nextSleepSec = null;

  constructor({ baseUrl, code, fetchImpl = globalThis.fetch, now = Date.now, sleep = sleepFor }) {
    const endpoint = new URL(TELEMETRY_PATH, baseUrl);
    if (!['http:', 'https:'].includes(endpoint.protocol) || !LOOPBACK_HOSTS.has(endpoint.hostname)) {
      throw new Error('Use an HTTP(S) loopback URL with 127.0.0.1 or [::1]');
    }
    if (typeof code !== 'string' || !/^[0-9]{8}$/.test(code)) {
      throw new Error('Device code must be a string of exactly eight digits');
    }
    this.#endpoint = endpoint.href;
    this.#code = code;
    this.#fetch = fetchImpl;
    this.#now = now;
    this.#sleep = sleep;
  }

  get lastReply() {
    return this.#lastReply;
  }

  get nextSleepSec() {
    return this.#nextSleepSec;
  }

  async ping(sample = {}) {
    const response = await this.#fetch(this.#endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-device-code': this.#code },
      body: JSON.stringify({ ...sample, code: this.#code, timestamp: sample.timestamp ?? new Date(this.#now()).toISOString() }),
      redirect: 'error',
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Telemetry request returned HTTP ${response.status}`);
    }
    const reply = await response.json();
    if (reply?.code !== this.#code || reply.success !== true) return null;
    if (!Number.isInteger(reply.nextInterval) || reply.nextInterval <= 0 || !Number.isSafeInteger(reply.nextInterval * 1000)) {
      throw new Error('Telemetry reply has an invalid nextInterval');
    }
    this.#lastReply = reply;
    this.#nextSleepSec = reply.nextInterval;
    return reply;
  }

  async waitForNextPing() {
    if (this.#nextSleepSec !== null) await this.#sleep(this.#nextSleepSec * 1000);
  }
}

/**
 * Wi-Fi collar with the firmware's event-driven sending (esp/qamqor_collar/qamqor_collar.ino + esp/core/qc_wake.h), without the
 * sleep: the caller owns the clock. A faithful port of the network task's decisions, not a model of the radio, TLS or Wi-Fi.
 *
 *   const c = new EventCollar({ baseUrl, code, epochBaseMs, fetchImpl });
 *   c.reset(0, 0);                                   // first send due at once
 *   c.gps({ valid, lat, lng, accuracy, speedKmh, fixMs }, nowMs);   // each GNSS epoch (the firmware: every 250 ms snapshot)
 *   const why = c.due(nowMs);                        // WakeReason.NONE | TIMER | FIRST_FIX | MOVED | LOST
 *   const out = await c.send(nowMs, why);            // one POST; out.waitSec / out.accepted / out.reply / out.status
 *   c.finish(doneMs, out);                           // after the (virtual) request duration: reply or failure goes to the scheduler
 *
 * `nowMs` is a monotonic millisecond counter (the firmware's millis()); `epochBaseMs + nowMs` is the wall clock used for the
 * body's `timestamp`, truncated to whole seconds exactly like the firmware (strftime without fractions).
 * eventsEnabled=false never raises an event: the collar then behaves like the old firmware (server timer only).
 */
export class EventCollar {
  #endpoint; #code; #fetch; #epochBaseMs; #eventsEnabled; #jitter; #skewMs; #cfg;
  scheduler;
  #lastSentSec = 0; #errCount = 0; #firstReplyOk = false;
  /** Counters for tests and metrics (no coordinates). */
  #cueRetry = false;
  stats = { sends: 0, byReason: { timer: 0, 'first-fix': 0, moved: 0, lost: 0, protect: 0 }, sameSecond: 0, accepted: 0, failed: 0, guardWaits: 0, pulseOnly: 0, resyncs: 0, cuesDelivered: 0, cuesDiscarded: 0, staleReplies: 0 };

  constructor({ baseUrl, code, epochBaseMs = 0, fetchImpl = globalThis.fetch, wake = {}, eventsEnabled = true, jitter = () => 0.5, clockSkewMs = 0 }) {
    const endpoint = new URL(TELEMETRY_PATH, baseUrl);
    if (!['http:', 'https:'].includes(endpoint.protocol) || !LOOPBACK_HOSTS.has(endpoint.hostname)) {
      throw new Error('Use an HTTP(S) loopback URL with 127.0.0.1 or [::1]');
    }
    if (typeof code !== 'string' || !/^[0-9]{8}$/.test(code)) throw new Error('Device code must be a string of exactly eight digits');
    this.#endpoint = endpoint.href; this.#code = code; this.#fetch = fetchImpl; this.#epochBaseMs = epochBaseMs;
    this.#eventsEnabled = eventsEnabled; this.#jitter = jitter; this.#skewMs = clockSkewMs; this.#cfg = { ...DEFAULT_WAKE_CONFIG, ...wake };
    this.scheduler = new WakeScheduler({ ...wake, eventsEnabled });
  }

  reset(nowMs, firstDelayMs = 0) { this.scheduler.reset(nowMs >>> 0, firstDelayMs); }

  /** fix: { valid, lat, lng, accuracy, speedKmh, fixMs, epochId }. The firmware calls this after each snapshot; returns the event raised, if any.
   *  The scheduler VETS the fix (freshness, accuracy, epoch dedupe, jump quarantine); every body is built from what it kept. */
  gps(fix, nowMs, clockValid = true) {
    return this.scheduler.onFix({
      valid: !!fix.valid, latE7: Math.round((fix.lat ?? 0) * 1e7), lonE7: Math.round((fix.lng ?? 0) * 1e7),
      accuracyM: fix.accuracy ?? 999, speedKmh: fix.speedKmh ?? 0, fixMs: fix.fixMs >>> 0, epochKnown: fix.epochKnown ?? true, epochId: fix.epochId ?? 0,
    }, nowMs >>> 0, clockValid);
  }

  due(nowMs) { return this.scheduler.due(nowMs >>> 0); }
  /** The notification the network task would have received (xTaskNotifyGive): taking it clears it. */
  takeNotify() { return this.scheduler.takeNotify(); }
  get clockSkewMs() { return this.#skewMs; }
  /** Test hook: the collar's wall clock jumps (a step of the RTC, an NTP error). */
  setClockSkew(ms) { this.#skewMs = ms; }
  waitMs(nowMs) { return this.scheduler.waitMs(nowMs >>> 0); }

  /**
   * One attempt (sketch: sendTelemetry). Returns { accepted, waitSec, reply, status, reason, fixAgeMs, sentAtMs } and does NOT yet tell the
   * scheduler: call finish() when the request is over, so that fixes arriving meanwhile see the old reference (as on the board).
   */
  async send(nowMs, why, requestMs = 0) {
    const at = nowMs;
    this.scheduler.onSendStart(at >>> 0, why);
    // nextStamp(): never a repeated or older second (the server's dedupe key); a clock step back beyond 100 s sends pulse-only
    const wallSec = Math.floor((this.#epochBaseMs + at + this.#skewMs) / 1000);
    const stamp = nextStamp(wallSec, this.#lastSentSec, 100, 600);
    if (stamp !== null && stamp === this.#lastSentSec) this.stats.sameSecond++;
    if (stamp !== null && stamp !== wallSec) this.stats.guardWaits++;
    const bodyFix = this.scheduler.body(at >>> 0);
    const body = { code: this.#code, signal: -60, speedKmh: 0, satellites: 8 };
    const retrySent = this.#cueRetry;                           // the previous automatic cue was discarded: this body asks for it again
    if (retrySent) body.cueRetry = true;
    const sent = { hadPosition: false, latE7: 0, lonE7: 0, accuracyM: 999, clockBlocked: stamp === null };
    if (stamp !== null) {
      this.#lastSentSec = stamp;
      body.timestamp = new Date(stamp * 1000).toISOString().replace('.000Z', 'Z');
      if (bodyFix.hasPosition) {
        body.latitude = bodyFix.latE7 / 1e7; body.longitude = bodyFix.lonE7 / 1e7;
        body.accuracy = Number(bodyFix.accuracyM.toFixed(1));
        body.speedKmh = Number(bodyFix.speedKmh.toFixed(1));        // the very speed the scheduler saw for this fix
        sent.hadPosition = true; sent.latE7 = bodyFix.latE7; sent.lonE7 = bodyFix.lonE7; sent.accuracyM = bodyFix.accuracyM;
      }
    } else this.stats.pulseOnly++;
    this.stats.sends++;
    this.stats.byReason[wakeReasonName(why)]++;
    const out = { accepted: false, waitSec: 0, reply: null, status: 0, reason: why, fixAgeMs: 0, sentAtMs: at, wake: { ...sent }, bodyFixMs: sent.hadPosition ? (this.scheduler.last?.fixMs ?? at) : at, pulseOnly: stamp === null, cue: null, stale: false, postMs: requestMs, requestMs, failKind: 0, attemptGen: this.scheduler.linkGen(), resynced: false, retrySent };
    let response;
    try {
      response = await this.#fetch(this.#endpoint, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-device-code': this.#code }, body: JSON.stringify(body), redirect: 'error',
      });
    } catch {
      this.#errCount++; out.waitSec = this.#backoff(); out.failKind = 1; return out;   // no HTTP answer at all
    }
    out.status = response.status;
    const text = await response.text();
    // The server's time (HTTP Date header of ANY reply; 400 "time outside the window" carries it too): a large difference resynchronises the clock.
    const serverSec = parseHttpDate(response.headers.get('date'));
    let resynced = false;
    if (serverSec !== null) {
      const wall = Math.floor((this.#epochBaseMs + at + this.#skewMs) / 1000);
      const nw = clockResync(wall, serverSec, out.requestMs ?? 0);
      if (nw !== null) { this.#skewMs += (nw - wall) * 1000; this.#lastSentSec = 0; this.stats.resyncs++; resynced = true; out.resynced = true; }
    }
    if (response.status >= 500) { this.#errCount++; out.waitSec = this.#backoff(); return out; }
    if (response.status === 401 || response.status === 403) { out.waitSec = 300; return out; }
    if (response.status === 429) {
      let ra = 0;
      try { ra = Number(JSON.parse(text).retryAfterSec) || 0; } catch { /* body is not JSON */ }
      if (ra <= 0) ra = Number(response.headers.get('retry-after')) || 0;
      if (ra <= 0) ra = 60;
      out.waitSec = Math.min(Math.max(ra, 5), 3600); return out;
    }
    if (response.status !== 200) { out.waitSec = resynced ? 2 : 60; return out; }
    let reply; try { reply = JSON.parse(text); } catch { reply = null; }
    if (!reply || reply.success !== true || reply.code !== this.#code) { this.#errCount++; out.waitSec = this.#backoff(); return out; }
    if (reply.positionAccepted === false) {
      // received, but the position was NOT accepted (stale): not a success; wait like after a short failure and send again
      this.stats.staleReplies++; out.stale = true; this.#errCount++; out.waitSec = this.#backoff(); return out;
    }
    this.#errCount = 0; this.#firstReplyOk = true;
    const ni = Number.isFinite(reply.nextInterval) ? Math.trunc(reply.nextInterval) : 300;
    out.waitSec = Math.min(Math.max(ni, 1), 3600);
    out.accepted = true; out.reply = reply;
    // a GPS_MANUAL reply measured the MANUAL point, not the collar's position: never a geometric reference
    const unknown = reply.zone === 'UNKNOWN' || typeof reply.distanceToBorderMeters !== 'number' || reply.controlMode === 'GPS_MANUAL';
    out.wake.protectSec = Number.isFinite(reply.nearBorderIntervalSec) ? Math.trunc(reply.nearBorderIntervalSec) : 0;
    out.wake.priorityPaceSec = Number.isFinite(reply.nearBorderPriorityIntervalSec) ? Math.trunc(reply.nearBorderPriorityIntervalSec) : 0;
    out.wake.protectJitterMs = Math.floor(this.#jitter() * 1000);
    out.wake.policyV2 = Number(reply.wifiPolicyVersion) >= 2;
    out.wake.slackKnown = Number.isFinite(reply.cueSlackM) && !unknown;
    out.wake.cueSlackM = out.wake.slackKnown ? reply.cueSlackM : 0;
    out.wake.cueEscapeKmh = out.wake.slackKnown && Number.isFinite(reply.cueEscapeKmh) ? reply.cueEscapeKmh : 0;
    out.wake.distanceKnown = !unknown;
    out.wake.distanceM = unknown ? 0 : Math.abs(reply.distanceToBorderMeters);
    out.wake.outside = typeof reply.inFence === 'boolean' ? !reply.inFence : reply.zone === 'RED' || reply.zone === 'ESCAPE';
    return out;
  }

  /** The request is over at `doneMs`: hand the outcome to the scheduler. Returns the event raised by re-evaluating the latest fix. */
  finish(doneMs, out) {
    if (out.accepted) {
      this.stats.accepted++;
      // The automatic cue of the reply passes cueVerdict with the position the collar has NOW (a reply that came back late, or for a place the
      // animal has left, must not trigger the actuator): a discarded cue asks for an immediate re-evaluation instead.
      const r = out.reply;
      const wantsCue = !!(r.sound || r.vibrate);
      let verdict = 0;
      if (wantsCue) {
        const inp = cueInputFor(this.#cfg, out.wake, out.bodyFixMs >>> 0, this.scheduler.vetted, this.scheduler.haveVetted, doneMs >>> 0);
        verdict = cueVerdict(this.#cfg, inp);
      }
      out.cue = { wanted: wantsCue, verdict, sound: wantsCue && verdict === 0 && !!r.sound, vibrate: wantsCue && verdict === 0 && !!r.vibrate };
      if (out.retrySent) this.#cueRetry = false;                 // the retry body was accepted (an unaccepted one keeps the flag)
      if (wantsCue) { if (verdict === 0) this.stats.cuesDelivered++; else { this.stats.cuesDiscarded++; this.#cueRetry = !!out.wake.slackKnown; } }   // only a server that sends cueSlackM knows the field (an older one would answer 400 to it)
      const ev = this.scheduler.onReply(doneMs >>> 0, out.wake, out.waitSec);
      if (wantsCue && verdict !== 0) this.scheduler.requestReassess(doneMs >>> 0);
      this.#afterResync(doneMs >>> 0, out);
      return ev;
    }
    this.stats.failed++;
    // random extra wait (never negative): collars of one farm do not retry in step after a 429 / 5xx
    this.scheduler.onFailure(doneMs >>> 0, out.waitSec, Math.floor(this.#jitter() * Math.min(out.waitSec * 250, 2000)), out.failKind, out.attemptGen);
    this.#afterResync(doneMs >>> 0, out);
    return WakeReason.NONE;
  }

  /** One recovery transition: after a successful clock resync with a fresh vetted fix, the next send is a properly timestamped position, now. */
  #afterResync(doneMs, out) {
    if (!out.resynced) return;
    const v = this.scheduler.vetted;
    if (this.scheduler.haveVetted && v && !v.expired && elapsed(doneMs, v.fixMs) <= this.#cfg.maxFixAgeMs) this.scheduler.expedite(doneMs);
  }

  /** Link events (the sketch registers them on the Wi-Fi event callback). */
  linkUp(nowMs) { this.scheduler.onLinkUp(nowMs >>> 0); }
  linkDown() { this.scheduler.onLinkDown(); }

  #backoff() {
    const shift = Math.min(this.#errCount > 1 ? this.#errCount - 1 : 0, 5);
    return Math.min(2 << shift, 60);
  }
  get firstReplyOk() { return this.#firstReplyOk; }
}

export { WakeReason, wakeReasonName };

async function main([baseUrl, code, countArg = '1', ...extra]) {
  const count = Number(countArg);
  if (!baseUrl || !code || !Number.isSafeInteger(count) || count < 1 || extra.length) {
    throw new Error('Usage: node collar-emulator.mjs <loopback-url> <8-digit-code> [ping-count]');
  }
  const collar = new CollarEmulator({ baseUrl, code });
  const syntheticFix = { latitude: 1.25, longitude: 2.5, accuracy: 5, signal: -70 };
  for (let i = 0; i < count; i++) {
    const reply = await collar.ping(syntheticFix);
    if (reply === null) throw new Error('Telemetry reply discarded');
    console.log(JSON.stringify(reply));
    if (i + 1 < count) await collar.waitForNextPing();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
