// JavaScript port of esp/core/qc_wake.h (WakeScheduler facade: FixTracker + evalTrigger + SendPlanner, cueVerdict, nextStamp, clockResync, parseHttpDate): when a Wi-Fi collar sends EARLIER than the server's poll timer.
// Same state machine, same constants, float32 arithmetic where the C++ uses float, uint32 millisecond arithmetic (wrap-safe).
// esp/emulator/wake.test.mjs replays seeded random operation scripts through this file AND through the real header
// (compiled with g++ from tools/wake-driver.cpp) and requires identical answers. Keep the two in step.
// Status: emulator only; the firmware itself has not been run on a board.

const f = Math.fround;
const u32 = (v) => v >>> 0;
const elapsed = (now, then) => u32(now - then);

export const WakeReason = Object.freeze({ NONE: 0, TIMER: 1, FIRST_FIX: 2, MOVED: 3, LOST: 4, PROTECT: 5, REASSESS: 6 });
export const wakeReasonName = (r) => ['none', 'timer', 'first-fix', 'moved', 'lost', 'protect', 'reassess'][r] ?? 'none';
export const CueVerdict = Object.freeze({ ALLOW: 0, STALE_REPLY: 1, NO_POSITION: 2, UNCERTAIN: 3 });

export const DEFAULT_WAKE_CONFIG = Object.freeze({
  minStepM: 3, minStepStillM: 15, stillNoiseFactor: 1.5, movingKmh: 2, minStepOutsideM: 15, marginM: 10, maxAccuracyM: 35, maxFixAgeMs: 3000, lostDebounceMs: 5000,
  maxSpeedMps: 8, maxQuarantine: 3, minSpacingMs: 1000, bucketCapacity: 10, bucketRefillMs: 12000, protectMs: 5000, eventsEnabled: true, cueMaxAgeMs: 5000, urgentMs: 2000, cueLineNearM: 5, cueLineFarM: 20, cueEscapeM: 100, cueEscapeKmh: 15,
});

const remaining = (t, now) => (((t - now) | 0) <= 0 ? 0 : u32(t - now));
const K_M = f(0.0111319);
const E7_TO_RAD = f(f(1e-7) * f(0.017453292));
const NEVER = 0xffffffff;

export function distM(aLat, aLon, bLat, bLon) {
  const dn = f(f(aLat - bLat) * K_M);
  const avg = Math.trunc((aLat + bLat) / 2);                 // int64 division truncates toward zero, like C++
  const cs = f(Math.cos(f(f(avg) * E7_TO_RAD)));
  const de = f(f(f(aLon - bLon) * K_M) * cs);
  return f(Math.sqrt(f(f(dn * dn) + f(de * de))));
}

/** The freshness rule shared by trigger and body (an expired fix stays expired until a new epoch). */
export function wakeFresh(c, fix, have, nowMs) { return !!have && !!fix.valid && !fix.expired && elapsed(nowMs, fix.fixMs) <= c.maxFixAgeMs; }

/** Float comparisons of a reply (the firmware does them outside the lock). */
export function wakeClassify(c, r) {
  const acc = f(r.accuracyM ?? 999);
  const good = !!r.hadPosition && acc >= 0 && acc <= c.maxAccuracyM;
  return { ...r, accuracyM: acc, good, usable: good && !!r.distanceKnown && f(r.distanceM ?? 0) >= 0 && !r.clockBlocked };
}

export function cueSlackLocal(c, d, outside) {
  let m = f(d);
  if (outside) { const e = f(c.cueEscapeM - d); if (e < m) m = e; }
  else {
    const a = f(Math.abs(f(d - c.cueLineNearM))), b = f(Math.abs(f(d - c.cueLineFarM)));
    if (a < m) m = a;
    if (b < m) m = b;
  }
  m = f(m - f(0.1));
  return m < 0 ? 0 : m;
}

export function cueVerdict(c, inp) {
  if (inp.replyAgeMs > c.cueMaxAgeMs) return CueVerdict.STALE_REPLY;
  if (!inp.haveCurrent) return CueVerdict.NO_POSITION;
  if (inp.distKnown) {
    if (inp.displacementM > inp.slackM) return CueVerdict.UNCERTAIN;
    if (inp.outside && inp.escapeKmh > 0 && inp.currentKmh >= inp.escapeKmh) return CueVerdict.UNCERTAIN;
  }
  return CueVerdict.ALLOW;
}

export function nextStamp(wallSec, lastSec, maxAheadSec = 100, resyncSec = 600) {
  if (lastSec === 0 || wallSec > lastSec) return u32(wallSec);
  const behind = lastSec - wallSec;
  if (behind >= resyncSec) return u32(wallSec);
  const s = u32(lastSec + 1);
  if (s - wallSec > maxAheadSec) return null;
  return s;
}

/** "Tue, 15 Dec 2026 09:30:05 GMT" -> seconds since 1970; null on anything else (mirror of parseHttpDate in qc_wake.h; refuses years before 2020). */
export function parseHttpDate(str) {
  const m = /^[A-Z][a-z]{2}, (\d{2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/.exec(String(str ?? '').trim());
  if (!m) return null;
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(m[2]);
  const year = Number(m[3]);
  if (mon < 0 || year < 2020 || year > 2100) return null;
  return Math.floor(Date.UTC(year, mon, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6])) / 1000);
}

/** CueInput for cueVerdict from what the collar has (mirror of cueInputFor). `current` = the planner's vetted fix. */
export function cueInputFor(c, sent, bodyFixMs, current, haveCurrent, nowMs) {
  const haveCur = wakeFresh(c, current ?? {}, haveCurrent, nowMs) && current.accuracyM <= c.maxAccuracyM;
  const outside = !!sent.outside, known = !!sent.slackKnown;
  const inp = {
    replyAgeMs: elapsed(nowMs, bodyFixMs), haveCurrent: haveCur, distKnown: !!(sent.hadPosition && sent.distanceKnown), outside,
    slackM: known ? f(sent.cueSlackM ?? 0) : cueSlackLocal(c, f(sent.distanceM ?? 0), outside),
    escapeKmh: known ? f(sent.cueEscapeKmh ?? 0) : (outside ? f(c.cueEscapeKmh) : 0),
    currentKmh: f(current?.speedKmh ?? 0), displacementM: 0,
  };
  if (haveCur && sent.hadPosition) inp.displacementM = distM(sent.latE7, sent.lonE7, current.latE7, current.lonE7);
  return inp;
}

export function clockResync(wallSec, serverSec, postMs) {
  const skew = serverSec - wallSec, tol = Math.floor(postMs / 1000) + 2;
  return skew > tol || skew < -tol ? serverSec : null;
}

export class WakeScheduler {
  constructor(config = {}) {
    this.c = { ...DEFAULT_WAKE_CONFIG, ...config };
    this.reset(0, 0);
  }

  reset(nowMs, firstDelayMs) {
    // planner
    this.healthy = false; this.timerDue = u32(nowMs + firstDelayMs);
    this.haveSend = false; this.lastSend = u32(nowMs);
    this.credit = u32(this.c.bucketCapacity * this.c.bucketRefillMs); this.lastRefill = u32(nowMs);
    this.ref = { usable: false, outside: false, wantFirstFix: true, d: 0, acc: 0, lat: 0, lon: 0, gen: 0 };
    this.protective_ = false; this.protectSec = 0; this.protectJitter = 0; this.capable_ = false; this.prioSec = 0; this.haveUrgent = false; this.lastUrgent = 0;
    this.pendingReason = WakeReason.NONE; this.pendingSince = 0; this.pendingPriority_ = false; this.hadPending = false; this.replyCheck = false;
    this.clockValid = false; this.wifiDown = false; this.linkUp = false; this.linkGenV = 0; this.dropped = 0;
    this.lostOut = false; this.lostInFlight = false; this.lostSince = 0;
    this.haveVetted = false; this.vetted = null; this.fixGen = 0;
    // facade
    this.clock = false; this.notify_ = false;
    // tracker
    this.everGood = false; this.lostFired = false; this.lastUsable = 0;
    this.haveGood = false; this.haveQuar = false; this.quarCount = 0; this.haveEpoch = false; this.lastEpoch = 0; this.expiredChange = false;
    this.last = null; this.quar = null;
  }

  // ---- tracker + facade ----
  onFix(fix, nowMs, clockValid) {
    this.clock = !!clockValid; this.notify_ = false; this.expiredChange = false;
    if (this.haveGood && !this.last.expired && elapsed(nowMs, this.last.fixMs) > this.c.maxFixAgeMs) { this.last = { ...this.last, expired: true }; this.expiredChange = true; }
    let lost = false;
    if (this.everGood && !this.lostFired && clockValid && elapsed(nowMs, this.lastUsable) >= this.c.lostDebounceMs) { this.lostFired = true; lost = true; }
    const accepted = this.#feedFix(fix, nowMs);
    let out = WakeReason.NONE;
    if (this.expiredChange) this.#publishFix(this.last);
    if (accepted) {
      for (let i = 0; i < 3; i++) {
        const fg = this.#publishFix(this.last);
        const ref = { ...this.ref };
        const r = this.#submit(this.#evalTrigger(ref, this.last), ref.gen, fg, nowMs, clockValid);
        if (!r.stale) { out = r.reason; this.notify_ = this.notify_ || r.notify; break; }
      }
    } else if (lost) {
      this.clockValid = !!clockValid;
      if (this.c.eventsEnabled) {
        if (!this.lostOut) this.lostSince = u32(nowMs);
        this.lostOut = true;
        this.#rederive();
        if (this.#active() && this.pendingReason === WakeReason.LOST) { this.notify_ = true; out = WakeReason.LOST; }
      }
    }
    return out;
  }

  #feedFix(fix, nowMs) {
    const fresh = !!fix.valid && elapsed(nowMs, fix.fixMs) <= this.c.maxFixAgeMs;
    if (!fresh) return false;
    const acc = f(fix.accuracyM);
    if (!(acc >= 0) || acc > this.c.maxAccuracyM) return false;
    const key = u32(fix.epochKnown ? fix.epochId : fix.fixMs);
    if (this.haveEpoch && key === this.lastEpoch) return false;
    this.haveEpoch = true; this.lastEpoch = key;
    const fx = { latE7: fix.latE7 | 0, lonE7: fix.lonE7 | 0, accuracyM: acc, speedKmh: f(fix.speedKmh ?? 0), fixMs: u32(fix.fixMs), valid: true, expired: false };
    if (this.haveGood && this.#isJump(this.last, fx)) {
      if (this.haveQuar && !this.#isJump(this.quar, fx)) {
        this.haveQuar = false; this.quarCount = 0;
      } else if (this.quarCount < this.c.maxQuarantine) {
        this.quar = fx; this.haveQuar = true; this.quarCount++;
        return false;
      } else {
        this.haveQuar = false; this.quarCount = 0;
      }
    } else {
      this.haveQuar = false; this.quarCount = 0;
    }
    this.last = fx; this.haveGood = true; this.everGood = true; this.lostFired = false; this.lastUsable = u32(nowMs);
    return true;
  }

  takeNotify() { const v = this.notify_; this.notify_ = false; return v; }

  // ---- planner ----
  #publishFix(v) {
    this.vetted = v; this.haveVetted = true; this.fixGen = u32(this.fixGen + 1);
    if (!v.expired) { this.lostOut = false; this.#rederive(); }
    return this.fixGen;
  }

  #submit(ev, refGen, fixGen, nowMs, clockValid) {
    this.clockValid = !!clockValid;
    if (refGen !== this.ref.gen || fixGen !== this.fixGen) return { reason: WakeReason.NONE, stale: true, notify: false };
    const before = this.waitMs(nowMs);
    this.protective_ = this.#active() && ev.protective;
    let notify = false, out = WakeReason.NONE;
    if (this.replyCheck) {
      this.replyCheck = false;
      if (this.hadPending && ev.reason === WakeReason.NONE) this.dropped = u32(this.dropped + 1);
      this.hadPending = false;
    }
    if (this.#active() && ev.reason !== WakeReason.NONE) {
      if (this.pendingReason === WakeReason.MOVED && ev.reason === WakeReason.MOVED && ev.priority && !this.pendingPriority_) { this.pendingPriority_ = true; notify = true; }
      out = this.#raise(ev.reason, nowMs, ev.priority);
      if (out !== WakeReason.NONE) notify = true;
    }
    if (this.waitMs(nowMs) < before) notify = true;
    return { reason: out, stale: false, notify };
  }

  requestReassess(nowMs) {
    if (!this.#active()) return WakeReason.NONE;
    const r = this.#raise(WakeReason.REASSESS, nowMs, true);
    if (r !== WakeReason.NONE) this.notify_ = true;
    return r;
  }

  waitMs(nowMs) {
    this.#refill(nowMs);
    let w = remaining(this.timerDue, nowMs);
    if (this.healthy) {
      if (this.protective_) { const p = remaining(this.#protectDue(), nowMs); if (p < w) w = p; }
      const ev = this.#evWait(nowMs);
      if (ev < w) w = ev;
    }
    if (this.haveSend) {
      const sp = remaining(u32(this.lastSend + this.c.minSpacingMs), nowMs);
      if (sp > w) w = sp;
    }
    return w;
  }

  due(nowMs) {
    if (this.waitMs(nowMs) !== 0) return WakeReason.NONE;
    if (remaining(this.timerDue, nowMs) === 0) return WakeReason.TIMER;
    if (this.healthy && this.#evWait(nowMs) === 0) return this.pendingReason;
    return WakeReason.PROTECT;
  }

  onSendStart(nowMs, why) {
    let ended = false;
    if (this.pendingReason === WakeReason.MOVED) {
      const fresh = this.haveGood && wakeFresh(this.c, this.last, true, nowMs);
      ended = !fresh || this.#evalTrigger({ ...this.ref }, this.last).reason === WakeReason.NONE;
    }
    if (ended && this.pendingReason === WakeReason.MOVED) this.dropped = u32(this.dropped + 1);
    this.#refill(nowMs);
    if (why === WakeReason.MOVED) this.credit = this.credit >= this.c.bucketRefillMs ? u32(this.credit - this.c.bucketRefillMs) : 0;
    if (this.#isUrgent(why, this.pendingPriority_)) { this.haveUrgent = true; this.lastUrgent = u32(nowMs); }
    this.haveSend = true; this.lastSend = u32(nowMs);
    this.pendingReason = WakeReason.NONE; this.pendingPriority_ = false;
    this.lostInFlight = this.lostOut;
  }

  /** reply: { hadPosition, latE7, lonE7, accuracyM, distanceKnown, distanceM, outside, protectSec, protectJitterMs, policyV2, clockBlocked } */
  onReply(nowMs, rin, intervalSec) {
    const r = wakeClassify(this.c, rin);
    this.healthy = true; this.wifiDown = false; this.capable_ = r.policyV2 !== false;
    this.timerDue = u32(nowMs + intervalSec * 1000);
    this.protectSec = u32(r.protectSec ?? 0); this.protectJitter = u32(r.protectJitterMs ?? 0); this.prioSec = u32(r.priorityPaceSec ?? 0) <= 3600 ? u32(r.priorityPaceSec ?? 0) : 0; this.protective_ = false;
    this.ref.gen = u32(this.ref.gen + 1);
    this.ref.wantFirstFix = !r.good && !r.clockBlocked;
    this.ref.usable = r.usable;
    if (r.usable) { this.ref.lat = r.latE7 | 0; this.ref.lon = r.lonE7 | 0; this.ref.acc = r.accuracyM; this.ref.d = f(r.distanceM); this.ref.outside = !!r.outside; }
    if (this.lostInFlight) { this.lostOut = false; this.lostInFlight = false; }
    this.hadPending = this.pendingReason !== WakeReason.NONE;
    this.pendingReason = WakeReason.NONE; this.pendingPriority_ = false;
    this.replyCheck = true;
    this.#rederive();
    let out = WakeReason.NONE;
    for (let i = 0; i < 3; i++) {
      const ref = { ...this.ref }, fg = this.fixGen;
      const ev = this.haveGood && wakeFresh(this.c, this.last, true, nowMs) ? this.#evalTrigger(ref, this.last) : { reason: WakeReason.NONE, protective: false, priority: false };
      const s = this.#submit(ev, ref.gen, fg, nowMs, this.clock);
      this.notify_ = this.notify_ || s.notify;
      out = s.reason;
      if (!s.stale) break;
    }
    return out;
  }

  /** kind: 0 SERVER, 1 NO_ANSWER, 2 LINK_DOWN (mirror of FailKind). */
  onFailure(nowMs, waitSec, jitterMs = 0, kind = 0, attemptGen = 0) {
    const changed = u32(attemptGen) !== this.linkGenV;
    const linkFailure = kind === 2 || (kind === 1 && changed);
    const recovered = linkFailure && changed && this.linkUp;
    this.healthy = false; this.wifiDown = linkFailure && !recovered;
    this.timerDue = recovered ? u32(nowMs) : u32(nowMs + waitSec * 1000 + jitterMs);
    this.lostInFlight = false;
    this.#rederive();
  }

  onLinkUp(nowMs) {
    this.linkGenV = u32(this.linkGenV + 1); this.linkUp = true;
    if (this.wifiDown) { this.wifiDown = false; this.timerDue = u32(nowMs); }
  }

  onLinkDown() { this.linkGenV = u32(this.linkGenV + 1); this.linkUp = false; }
  linkGen() { return this.linkGenV; }
  expedite(nowMs) { this.timerDue = u32(nowMs); }

  body(nowMs) {
    if (!this.haveGood) return { hasPosition: false, latE7: 0, lonE7: 0, accuracyM: 999, speedKmh: 0, fresh: false };
    const fresh = wakeFresh(this.c, this.last, true, nowMs);
    return { hasPosition: true, latE7: this.last.latE7, lonE7: this.last.lonE7, accuracyM: fresh ? this.last.accuracyM : 999, speedKmh: fresh ? this.last.speedKmh : 0, fresh };
  }

  pending() { return this.pendingReason; }
  pendingPriority() { return this.pendingPriority_; }
  pendingSinceMs() { return this.pendingSince; }
  referenceUsable() { return this.ref.usable; }
  protective() { return this.protective_; }
  capable() { return this.capable_; }
  lostOutstanding() { return this.lostOut; }
  droppedEvents() { return this.dropped; }
  creditMs() { return this.credit; }

  #active() { return !!this.c.eventsEnabled && this.capable_; }
  #stretchMs() { return this.protectSec * 1000 > this.c.protectMs && this.protectSec <= 3600 ? this.protectSec * 1000 : 0; }
  #paceMs() { const x = this.#stretchMs(); return x ? x : this.c.protectMs; }
  #protectDue() { return u32(this.lastSend + this.#paceMs() + this.protectJitter); }
  #isUrgent(r, priorityMoved) { return r === WakeReason.FIRST_FIX || r === WakeReason.LOST || r === WakeReason.REASSESS || (r === WakeReason.MOVED && !!priorityMoved); }
  #urgentIntervalMs() { return this.prioSec ? this.prioSec * 1000 : this.c.urgentMs; }

  #rederive() {
    if (this.lostOut && this.#active() && this.pendingReason === WakeReason.NONE) { this.pendingReason = WakeReason.LOST; this.pendingSince = this.lostSince; this.pendingPriority_ = true; }
    if (!this.lostOut && this.pendingReason === WakeReason.LOST) { this.pendingReason = WakeReason.NONE; this.pendingPriority_ = false; }
  }

  #evWait(nowMs) {
    if (this.pendingReason === WakeReason.NONE) return NEVER;
    let w = 0;
    if (this.pendingReason === WakeReason.MOVED && this.credit < this.c.bucketRefillMs) {
      const bw = this.c.bucketRefillMs - this.credit;
      const pw = remaining(this.#protectDue(), nowMs);
      w = bw < pw ? bw : pw;
    }
    if (this.#isUrgent(this.pendingReason, this.pendingPriority_)) {
      const ord = remaining(u32(this.lastSend + this.#paceMs()), nowMs);
      const ur = this.haveUrgent ? remaining(u32(this.lastUrgent + this.#urgentIntervalMs()), nowMs) : 0;
      const lim = ord < ur ? ord : ur;
      if (lim > w) w = lim;
    } else if (this.#stretchMs()) {
      const ord = remaining(u32(this.lastSend + this.#stretchMs()), nowMs);
      if (ord > w) w = ord;
    }
    return w;
  }

  #refill(nowMs) {
    const full = u32(this.c.bucketCapacity * this.c.bucketRefillMs);
    const add = elapsed(nowMs, this.lastRefill);
    this.lastRefill = u32(nowMs);
    const sum = u32(this.credit + add);
    this.credit = (sum < this.credit || sum > full) ? full : sum;
  }

  #isJump(a, b) {
    const dt = f(f(elapsed(b.fixMs, a.fixMs)) / f(1000));
    const limit = f(f(f(this.c.maxSpeedMps * dt) + a.accuracyM) + b.accuracyM);
    return distM(a.latE7, a.lonE7, b.latE7, b.lonE7) > limit;
  }

  #raise(r, nowMs, priority) {
    if (r === WakeReason.REASSESS) { if (this.pendingReason === WakeReason.REASSESS) return WakeReason.NONE; }
    else if (!this.clockValid || this.pendingReason !== WakeReason.NONE) return WakeReason.NONE;
    this.pendingReason = r; this.pendingSince = u32(nowMs); this.pendingPriority_ = !!priority;
    return r;
  }

  #evalTrigger(ref, fx) {
    if (ref.wantFirstFix) return { reason: WakeReason.FIRST_FIX, protective: false, priority: false };
    if (!ref.usable) return { reason: WakeReason.NONE, protective: false, priority: false };
    const unc = f(ref.acc + fx.accuracyM);
    let t = f(f(ref.d - this.c.marginM) - unc);
    let floorM = f(this.c.minStepM);
    if (!(fx.speedKmh >= this.c.movingKmh)) {
      floorM = f(this.c.minStepStillM);
      const noise = f(f(this.c.stillNoiseFactor) * unc);
      if (noise > floorM) floorM = noise;
    }
    if (ref.outside && floorM < this.c.minStepOutsideM) floorM = f(this.c.minStepOutsideM);
    if (t < floorM) t = floorM;
    const disp = distM(ref.lat, ref.lon, fx.latE7, fx.lonE7);
    return { reason: disp >= t ? WakeReason.MOVED : WakeReason.NONE, protective: f(t + unc) > ref.d, priority: !!ref.outside || f(disp + fx.accuracyM) >= ref.d };
  }
}
