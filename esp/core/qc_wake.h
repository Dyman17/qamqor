// Wi-Fi collar: when to send a telemetry packet EARLIER than the server's poll timer.
// Pure decision logic: no Arduino, no heap, no exceptions, time passed in (millis(), wrap-safe). Header-only so
// that the Arduino IDE / PlatformIO sketch (src_dir = qamqor_collar) needs only an include path, no extra .cpp.
// Status: host-tested only; not tested on hardware.
//
// The collar has NO polygon (the 8-digit code is not authentication, the server never sends one over this path).
// It only has what the last accepted reply told it: the position the server evaluated, the unsigned distance d to
// the border from that position, and which side. An animal cannot reach the border before it has moved about d
// metres from that position, so no packet is needed until the displacement from the reference approaches d:
//
//     send now when  displacement >= max(floor, d - margin - referenceAccuracy - currentAccuracy)
//
// (the accuracies are added because both positions may be off by that much in the unlucky direction). The floor keeps
// GPS jitter from looking like a walk: small (minStepM) while the receiver reports a real speed (Doppler speed, not
// derived from positions), large (minStepStillM, and at least 1.5 x the two accuracies) while it reports almost none.
// Near the border the server answers every 5 s anyway, so a conservative floor there costs at most that wait.
// The same rule covers the way back and moving further while outside (floor at least minStepOutsideM: the alert exists).
// Also wake on: the first good fix after having none (or after a reported loss) and a lost position (debounced).
// An unknown distance (no fence, UNKNOWN zone, null, a manual-position reply) gives plain interval behaviour.
//
// PROTECTIVE TIMER. The displacement trigger can only guarantee to notice the animal BEFORE the border when
// floor-or-threshold + accuracies < d. When it cannot (a slow animal, poor accuracy: the floor 1.5 x (refAcc + curAcc)
// exceeds the distance left) the collar keeps its OWN timer (protectMs, default 5 s, raised by the server's optional
// nearBorderIntervalSec when it stretches the cadence for a crowded farm), whatever nextInterval says. The same timer
// is the fallback of an empty token bucket. It is never active during a failure wait (backoff, 429, 401...).
//
// Pieces (so that the sketch keeps float maths out of its critical section):
//   FixTracker  Core 1 only, no lock: vets fixes (freshness, accuracy, GNSS epoch dedupe, jump quarantine, loss debounce).
//   evalTrigger pure function: (reference copy, vetted fix) -> reason + protective flag. Float maths, no lock.
//   SendPlanner integer / flag state shared by the two cores: take the lock around every call; nothing in it is heavy.
//   WakeScheduler  all three glued together for host tests and the emulator.
// Also here, pure and host-tested: cueVerdict (may an automatic cue from a possibly delayed reply be actuated?), nextStamp / clockResync /
// parseHttpDate (timestamps and clock recovery from the server's Date header), wakeClassify (float work outside the lock).
//
// What an event never does: shorten a wait that follows a failure (backoff, 429 Retry-After, 401/403, other 4xx).
// Events are allowed only while the last attempt was an accepted reply. Minimum spacing between ANY two sends
// (default 1 s, which also guarantees distinct whole-second `timestamp`s, the server's dedupe key) and a token
// bucket for event sends cap the request rate (see WakeConfig and docs/architecture/device-code-protocol.md).
#pragma once
#include <math.h>
#include <string.h>
#include "qc_common.h"

namespace qc {

enum class WakeReason : uint8_t { NONE = 0, TIMER, FIRST_FIX, MOVED, LOST, PROTECT, REASSESS };

inline const char* wakeReasonName(WakeReason r) {
  switch (r) {
    case WakeReason::TIMER: return "timer";
    case WakeReason::FIRST_FIX: return "first-fix";
    case WakeReason::MOVED: return "moved";
    case WakeReason::LOST: return "lost";
    case WakeReason::PROTECT: return "protect";
    case WakeReason::REASSESS: return "reassess";
    default: return "none";
  }
}

struct WakeConfig {
  float minStepM = 3.0f;           // inside and moving: never wake for less displacement than this
  float minStepStillM = 15.0f;     // inside and (almost) not moving: jitter of a standing animal must not look like a walk ...
  float stillNoiseFactor = 1.5f;   // ... and the floor is at least this x (reference + current accuracy)
  float movingKmh = 2.0f;          // receiver speed at or above this = moving
  float minStepOutsideM = 15.0f;   // outside: the alert exists already; a longer step bounds the traffic
  float marginM = 10.0f;           // safety margin subtracted from the border distance
  float maxAccuracyM = 35.0f;      // a fix worse than this is not "good" (the server calls it UNKNOWN above 35)
  uint32_t maxFixAgeMs = 3000;     // THE freshness criterion (trigger, body, loss): an older fix is not a position
  uint32_t lostDebounceMs = 5000;  // no USABLE vetted position for this long, after having had one: wake (and stay pending)
  float maxSpeedMps = 8.0f;        // implied speed above this (plus accuracies) = jump, quarantined (as qc_zone_filter)
  uint8_t maxQuarantine = 3;       // at most this many consecutive jump fixes are held back, then the new place is real
  uint32_t minSpacingMs = 1000;    // between any two sends (whole-second timestamps stay distinct)
  uint8_t bucketCapacity = 10;     // event sends: burst size (a walk up to the border needs ~7: one per 3 m over the last 20 m) ...
  uint32_t bucketRefillMs = 12000; // ... and one more every 12 s (sustained 5 per minute)
  uint32_t protectMs = 5000;       // protective timer, and the fallback of an empty bucket
  bool eventsEnabled = true;       // false: vet and track, never raise (the timer of the server only, as before the feature)
  uint32_t cueMaxAgeMs = 5000;     // an automatic cue from a reply older than this (since the fix the body was built from) is discarded
  uint32_t urgentMs = 2000;        // FIRST_FIX, LOST, REASSESS and breach-related MOVED: the first goes at once, the next not sooner than this (the server may raise it)
  // Zone lines of the server's policy, used ONLY when a reply carries no cueSlackM (an old server): inside 5 m and 20 m from the border, outside 100 m
  // (ESCAPE), ESCAPE above this speed. Strictest local rule; a newer server states its own limit in the reply.
  float cueLineNearM = 5.0f, cueLineFarM = 20.0f, cueEscapeM = 100.0f, cueEscapeKmh = 15.0f;
};

struct WakeFix {
  bool valid = false;        // the receiver has a position at all
  int32_t latE7 = 0, lonE7 = 0;
  float accuracyM = 1e9f;
  float speedKmh = 0.0f;     // receiver speed (0 when unknown: treated as standing)
  uint32_t fixMs = 0;        // millis() when the epoch was first seen
  bool epochKnown = false;   // epochId is meaningful (the receiver has a time). Validity is separate from the VALUE: 0 = midnight UTC is a real epoch
  uint32_t epochId = 0;      // the RECEIVER's own time of the epoch (TinyGPS++ time.value()); RMC + GGA of one epoch are counted once
  bool expired = false;      // latched by FixTracker when the fix aged out: it stays expired until a NEW epoch, also after a millis() cycle
};

// What an accepted reply tells about the packet it answered.
struct WakeReply {
  bool hadPosition = false;      // the body carried a position
  int32_t latE7 = 0, lonE7 = 0;  // that position
  float accuracyM = 999.0f;      // and its accuracy (999 = last known, the receiver had lost the fix)
  bool distanceKnown = false;    // reply had a zone other than UNKNOWN and a distanceToBorderMeters (and not a manual point)
  float distanceM = 0.0f;        // unsigned
  bool outside = false;          // inFence == false
  uint32_t protectSec = 0;       // optional nearBorderIntervalSec of the reply: the server stretched the cadence (0 = none)
  uint32_t priorityPaceSec = 0;  // optional nearBorderPriorityIntervalSec: how often ONE collar may send a breach-related (priority) event ahead of the stretched pace (0 = not announced: unpaced)
  uint32_t protectJitterMs = 0;  // random phase added to the protective timer (the caller draws it: collars of a farm do not run in step)
  bool slackKnown = false;       // the reply carried cueSlackM (distance the animal may move from the submitted position before the cue policy changes)
  float cueSlackM = 0.0f, cueEscapeKmh = 0.0f;   // ... and, for an outside reply, the ESCAPE speed (0 = none)
  bool policyV2 = true;          // the reply carried the server's capability flag (wifiPolicyVersion >= 2). False = an old server: timer only
  bool clockBlocked = false;     // the body went out without time (clock not trusted): it says nothing about the position, no first-fix chase
  bool classified = false;       // good / usable below were computed (wakeClassify), outside the lock
  bool good = false, usable = false;
};

// Float comparisons of a reply, done by the caller outside the lock.
inline void wakeClassify(const WakeConfig& c, WakeReply& r) {
  r.good = r.hadPosition && r.accuracyM >= 0.0f && r.accuracyM <= c.maxAccuracyM;
  r.usable = r.good && r.distanceKnown && r.distanceM >= 0.0f && !r.clockBlocked;
  r.classified = true;
}

// Reference copy handed to evalTrigger (taken under the lock, used outside it).
struct WakeRef {
  bool usable = false, outside = false, wantFirstFix = true;
  float d = 0, acc = 0;
  int32_t lat = 0, lon = 0;
  uint32_t gen = 0;          // changes with every accepted reply: a result computed for an older one is discarded
};

// priority: the fix may be at or over the border (or the animal is already outside): a breach-related event, it may use the priority share
// of the farm budget and is not paced by a stretched cadence.
struct WakeEval { WakeReason reason = WakeReason::NONE; bool protective = false; bool priority = false; };

struct WakeBody {
  bool hasPosition = false;
  int32_t latE7 = 0, lonE7 = 0;
  float accuracyM = 999.0f;  // 999 when the position is not fresh (it is then only the last known place)
  float speedKmh = 0.0f;     // the speed the scheduler saw for this very fix (0 when not fresh)
  bool fresh = false;
};

inline float wakeDistM(int32_t aLat, int32_t aLon, int32_t bLat, int32_t bLon) {
  const float kM = 0.0111319f;  // metres per 1e-7 degree of latitude
  const float dn = (float)((int64_t)aLat - (int64_t)bLat) * kM;
  const float cs = cosf((float)(((int64_t)aLat + (int64_t)bLat) / 2) * 1e-7f * 0.017453292f);
  const float de = (float)((int64_t)aLon - (int64_t)bLon) * kM * cs;
  return sqrtf(dn * dn + de * de);
}

inline bool wakeFresh(const WakeConfig& c, const WakeFix& f, bool have, uint32_t nowMs) {
  return have && f.valid && !f.expired && elapsedMs(nowMs, f.fixMs) <= c.maxFixAgeMs;
}

inline WakeBody wakeBody(const WakeConfig& c, const WakeFix& vetted, bool haveVetted, uint32_t nowMs) {
  WakeBody b;
  if (!haveVetted || !vetted.valid) return b;
  b.hasPosition = true; b.latE7 = vetted.latE7; b.lonE7 = vetted.lonE7;
  if (wakeFresh(c, vetted, true, nowMs)) { b.fresh = true; b.accuracyM = vetted.accuracyM; b.speedKmh = vetted.speedKmh; }
  return b;
}

inline WakeEval evalTrigger(const WakeConfig& c, const WakeRef& ref, const WakeFix& f) {
  WakeEval e;
  if (ref.wantFirstFix) { e.reason = WakeReason::FIRST_FIX; return e; }
  if (!ref.usable) return e;
  const float unc = ref.acc + f.accuracyM;
  float t = ref.d - c.marginM - unc;
  float floorM = c.minStepM;
  if (!(f.speedKmh >= c.movingKmh)) {
    floorM = c.minStepStillM;
    const float noise = c.stillNoiseFactor * unc;
    if (noise > floorM) floorM = noise;
  }
  if (ref.outside && floorM < c.minStepOutsideM) floorM = c.minStepOutsideM;
  if (t < floorM) t = floorM;
  e.protective = (t + unc > ref.d);
  const float disp = wakeDistM(ref.lat, ref.lon, f.latE7, f.lonE7);
  if (disp >= t) e.reason = WakeReason::MOVED;
  e.priority = ref.outside || (disp + f.accuracyM >= ref.d);
  return e;
}

// ---- may an automatic cue be actuated? ----
// A reply can arrive long after the body was built (HTTP blocked, a slow network): the animal may have walked back inside, run off, or the receiver
// lost the fix. The automatic cue (the zone's sound / vibration, NOT the owner's test commands) is discarded when
//   - the reply is older than cueMaxAgeMs since the fix the body was built from, or
//   - there is no usable current vetted position, or
//   - the displacement since the SUBMITTED position exceeds the limit the server gave (cueSlackM: the distance to the nearest zone line in any
//     direction, ESCAPE line included; no noise floor overrides it), or
//   - the animal is outside and now faster than the ESCAPE speed.
// Without cueSlackM (an old server) the same limit is computed from the zone lines in WakeConfig. A discarded cue asks for a reassessment.
enum class CueVerdict : uint8_t { ALLOW = 0, STALE_REPLY, NO_POSITION, UNCERTAIN };

struct CueInput {
  uint32_t replyAgeMs = 0;      // now - the time of the fix the body was built from
  bool haveCurrent = false;     // a fresh, vetted position exists now
  bool distKnown = false;       // the reply measured the submitted position
  bool outside = false;
  float slackM = 0, escapeKmh = 0, displacementM = 0, currentKmh = 0;
};

inline float cueSlackLocal(const WakeConfig& c, float d, bool outside) {
  float m = d;
  if (outside) { const float e = c.cueEscapeM - d; if (e < m) m = e; }
  else {
    const float a = fabsf(d - c.cueLineNearM), b = fabsf(d - c.cueLineFarM);
    if (a < m) m = a;
    if (b < m) m = b;
  }
  m -= 0.1f;
  return m < 0.0f ? 0.0f : m;
}

inline CueVerdict cueVerdict(const WakeConfig& c, const CueInput& in) {
  if (in.replyAgeMs > c.cueMaxAgeMs) return CueVerdict::STALE_REPLY;
  if (!in.haveCurrent) return CueVerdict::NO_POSITION;
  if (in.distKnown) {
    if (in.displacementM > in.slackM) return CueVerdict::UNCERTAIN;
    if (in.outside && in.escapeKmh > 0.0f && in.currentKmh >= in.escapeKmh) return CueVerdict::UNCERTAIN;
  }
  return CueVerdict::ALLOW;
}

// Builds the input from what the sketch has (outside the lock).
inline CueInput cueInputFor(const WakeConfig& c, const WakeReply& sent, uint32_t bodyFixMs, const WakeFix& current, bool haveCurrent, uint32_t nowMs) {
  CueInput in;
  in.replyAgeMs = elapsedMs(nowMs, bodyFixMs);
  in.haveCurrent = wakeFresh(c, current, haveCurrent, nowMs) && current.accuracyM <= c.maxAccuracyM;
  in.distKnown = sent.hadPosition && sent.distanceKnown;
  in.outside = sent.outside;
  in.slackM = sent.slackKnown ? sent.cueSlackM : cueSlackLocal(c, sent.distanceM, sent.outside);
  in.escapeKmh = sent.slackKnown ? sent.cueEscapeKmh : (sent.outside ? c.cueEscapeKmh : 0.0f);
  in.currentKmh = current.speedKmh;
  in.displacementM = (in.haveCurrent && sent.hadPosition) ? wakeDistM(sent.latE7, sent.lonE7, current.latE7, current.lonE7) : 0.0f;
  return in;
}

// ---- clock ----
// Wall-clock second for the body. `lastSec` = second of the last body (0 = none). Never a repeated or older second. After a clock step back
// the stamp stays monotone (last + 1) while within `maxAheadSec` of the wall clock; 100..`resyncSec` back is not trusted (false = pulse-only
// for now); `resyncSec` or more is a re-synchronisation. The collar also resyncs from the server's Date header (clockResync), so a pulse-only
// body is a one-off and not a state.
inline bool nextStamp(uint32_t wallSec, uint32_t lastSec, uint32_t maxAheadSec, uint32_t resyncSec, uint32_t* out) {
  if (lastSec == 0 || wallSec > lastSec) { *out = wallSec; return true; }
  const uint32_t behind = lastSec - wallSec;
  if (behind >= resyncSec) { *out = wallSec; return true; }
  const uint32_t s = lastSec + 1;
  if (s - wallSec > maxAheadSec) return false;
  *out = s;
  return true;
}

// The server's time comes over TLS with an authenticated reply (HTTP Date header, 1 s resolution). The collar takes it when its own clock
// differs by more than the uncertainty of the exchange (the request time) plus 2 s. Returns true and the new wall second.
inline bool clockResync(uint32_t wallSec, uint32_t serverSec, uint32_t postMs, uint32_t* newWall) {
  const int64_t skew = (int64_t)serverSec - (int64_t)wallSec;
  const int64_t tol = (int64_t)(postMs / 1000) + 2;
  if (skew > tol || skew < -tol) { *newWall = serverSec; return true; }
  return false;
}

// "Sun, 06 Nov 1994 08:49:37 GMT" -> seconds since 1970. false on anything else.
inline bool parseHttpDate(const char* s, uint32_t* out) {
  if (!s) return false;
  static const char* mon[12] = {"Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"};
  while (*s && *s != ',') s++;
  if (*s != ',') return false;
  s++;
  while (*s == ' ') s++;
  auto num = [&](int digits, int* v) { int r = 0; for (int i = 0; i < digits; i++) { if (*s < '0' || *s > '9') return false; r = r * 10 + (*s - '0'); s++; } *v = r; return true; };
  int d, y, h, mi, se, m = -1;
  if (!num(2, &d)) return false;
  while (*s == ' ') s++;
  for (int i = 0; i < 12; i++) if (s[0] == mon[i][0] && s[1] == mon[i][1] && s[2] == mon[i][2]) m = i;
  if (m < 0) return false;
  s += 3;
  while (*s == ' ') s++;
  if (!num(4, &y)) return false;
  while (*s == ' ') s++;
  if (!num(2, &h) || *s++ != ':' || !num(2, &mi) || *s++ != ':' || !num(2, &se)) return false;
  if (d < 1 || d > 31 || h > 23 || mi > 59 || se > 60 || y < 2020 || y > 2100) return false;
  // days from civil (Howard Hinnant)
  const int m1 = m + 1;
  int yy = y - (m1 <= 2 ? 1 : 0);
  const int era = yy / 400, yoe = yy - era * 400, mp = (m1 + 9) % 12;
  const int doy = (153 * mp + 2) / 5 + d - 1, doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  const int64_t days = (int64_t)era * 146097 + doe - 719468;
  *out = (uint32_t)(days * 86400 + h * 3600 + mi * 60 + se);
  return true;
}

enum class FixEvent : uint8_t { NONE = 0, ACCEPTED, LOST };

// Core 1 only (no lock): decides which fixes count.
class FixTracker {
 public:
  explicit FixTracker(const WakeConfig& c = WakeConfig()) : c_(c) { reset(); }
  void reset() {
    everGood_ = lostFired_ = false; lastUsable_ = 0;
    haveGood_ = haveQuar_ = false; quarCount_ = 0; haveEpoch_ = false; lastEpoch_ = 0; expiredChange_ = false;
    last_ = WakeFix(); quar_ = WakeFix();
  }
  // ACCEPTED: last() is a new vetted fix (evaluate it). LOST: the time since the last USABLE vetted position reached the debounce (fresh but
  // poor epochs do not hide it); once per episode. takeExpiredChange(): the vetted fix just aged out (publish it: it stays expired).
  FixEvent feed(const WakeFix& f, uint32_t nowMs, bool clockValid) {
    expiredChange_ = false;
    if (haveGood_ && !last_.expired && elapsedMs(nowMs, last_.fixMs) > c_.maxFixAgeMs) { last_.expired = true; expiredChange_ = true; }
    FixEvent lost = FixEvent::NONE;
    if (everGood_ && !lostFired_ && clockValid && elapsedMs(nowMs, lastUsable_) >= c_.lostDebounceMs) { lostFired_ = true; lost = FixEvent::LOST; }
    const bool fresh = f.valid && elapsedMs(nowMs, f.fixMs) <= c_.maxFixAgeMs;
    if (!fresh) return lost;
    if (!(f.accuracyM >= 0.0f) || f.accuracyM > c_.maxAccuracyM) return lost;            // poor: not a position (and not hiding a loss)
    const uint32_t key = f.epochKnown ? f.epochId : f.fixMs;                              // epoch 0 (midnight UTC) is a real epoch
    if (haveEpoch_ && key == lastEpoch_) return lost;                                      // same epoch seen again (RMC + GGA)
    haveEpoch_ = true; lastEpoch_ = key;

    if (haveGood_ && isJump(last_, f)) {
      if (haveQuar_ && !isJump(quar_, f)) {
        haveQuar_ = false; quarCount_ = 0;
      } else if (quarCount_ < c_.maxQuarantine) {
        quar_ = f; haveQuar_ = true; quarCount_++;
        return lost;
      } else {
        haveQuar_ = false; quarCount_ = 0;
      }
    } else {
      haveQuar_ = false; quarCount_ = 0;
    }
    last_ = f; last_.expired = false; haveGood_ = true; everGood_ = true; lostFired_ = false; lastUsable_ = nowMs;
    return FixEvent::ACCEPTED;
  }
  bool takeExpiredChange() { const bool v = expiredChange_; expiredChange_ = false; return v; }
  const WakeFix& last() const { return last_; }
  bool haveVetted() const { return haveGood_; }
  bool fresh(uint32_t nowMs) const { return wakeFresh(c_, last_, haveGood_, nowMs); }
  WakeBody body(uint32_t nowMs) const { return wakeBody(c_, last_, haveGood_, nowMs); }

 private:
  bool isJump(const WakeFix& a, const WakeFix& b) const {
    const float dt = (float)elapsedMs(b.fixMs, a.fixMs) / 1000.0f;
    const float limit = c_.maxSpeedMps * dt + a.accuracyM + b.accuracyM;
    return wakeDistM(a.latE7, a.lonE7, b.latE7, b.lonE7) > limit;
  }
  WakeConfig c_;
  bool everGood_, lostFired_; uint32_t lastUsable_;
  bool haveGood_; WakeFix last_;
  bool haveQuar_; WakeFix quar_; uint8_t quarCount_;
  bool haveEpoch_; uint32_t lastEpoch_;
  bool expiredChange_;
};

struct SubmitResult { bool stale = false; bool notify = false; };

// How an attempt failed. SERVER: a real answer (429, 401, 5xx, invalid reply): never a link failure. NO_ANSWER: no HTTP answer at all (the link may
// have dropped and come back during the POST). LINK_DOWN: the link was not up when the attempt began or ended.
enum class FailKind : uint8_t { SERVER = 0, NO_ANSWER, LINK_DOWN };

// Shared by the two cores; take the lock around every call. Integer and flag work only (copies of floats are not maths).
class SendPlanner {
 public:
  explicit SendPlanner(const WakeConfig& c = WakeConfig()) : c_(c) { reset(0, 0); }

  void reset(uint32_t nowMs, uint32_t firstDelayMs) {
    healthy_ = false; timerDue_ = nowMs + firstDelayMs;
    haveSend_ = false; lastSend_ = nowMs;
    credit_ = (uint32_t)c_.bucketCapacity * c_.bucketRefillMs; lastRefill_ = nowMs;
    ref_ = WakeRef(); protective_ = false; protectSec_ = 0; protectJitter_ = 0; capable_ = false; prioSec_ = 0; haveUrgent_ = false; lastUrgent_ = 0;
    pending_ = WakeReason::NONE; pendingSince_ = 0; pendingPriority_ = false; hadPending_ = false; replyCheck_ = false;
    clockValid_ = false; wifiDown_ = false; linkUp_ = false; linkGen_ = 0; dropped_ = 0;
    lostOutstanding_ = false; lostBodyInFlight_ = false; lostSince_ = 0;
    haveVetted_ = false; vetted_ = WakeFix(); fixGen_ = 0;
  }

  // Publishes the vetted fix (also re-published when it expires). Returns its generation: a result computed for an older fix is discarded.
  uint32_t publishFix(const WakeFix& vetted) {
    vetted_ = vetted; haveVetted_ = true; fixGen_++;
    if (!vetted.expired) { lostOutstanding_ = false; rederive(); }   // a usable fix is back: the loss is over
    return fixGen_;
  }
  const WakeFix& vetted() const { return vetted_; }
  bool haveVetted() const { return haveVetted_; }
  uint32_t fixGen() const { return fixGen_; }
  WakeRef ref() const { return ref_; }

  // Result of evalTrigger for reference generation `refGen` and fix generation `fixGen`. res->stale: either changed meanwhile (the caller
  // evaluates again with fresh copies). res->notify: the net task must look again (an event was raised, upgraded, or the next deadline moved earlier).
  WakeReason submit(const WakeEval& ev, uint32_t refGen, uint32_t fixGen, uint32_t nowMs, bool clockValid, SubmitResult* res = nullptr) {
    clockValid_ = clockValid;
    if (res) *res = SubmitResult();
    if (refGen != ref_.gen || fixGen != fixGen_) { if (res) res->stale = true; return WakeReason::NONE; }
    const uint32_t before = waitMs(nowMs);
    protective_ = active() && ev.protective;                 // events off or an old server = the server's timer only
    bool raisedNew = false;
    WakeReason out = WakeReason::NONE;
    if (replyCheck_) {
      replyCheck_ = false;
      if (hadPending_ && ev.reason == WakeReason::NONE) dropped_++;
      hadPending_ = false;
    }
    if (active() && ev.reason != WakeReason::NONE) {
      if (pending_ == WakeReason::MOVED && ev.reason == WakeReason::MOVED && ev.priority && !pendingPriority_) { pendingPriority_ = true; if (res) res->notify = true; }
      out = raise(ev.reason, nowMs, ev.priority);
      raisedNew = out != WakeReason::NONE;
    }
    if (res && (raisedNew || waitMs(nowMs) < before)) res->notify = true;
    return out;
  }

  // THE loss state: lostOutstanding_. It is set here and cleared only by an accepted reply to a body that was started while it was set (that body
  // represented the loss) or by a usable fix. A pending LOST is derived from it (rederive), never kept separately.
  WakeReason raiseLost(uint32_t nowMs, bool clockValid, SubmitResult* res = nullptr) {
    clockValid_ = clockValid;
    if (res) *res = SubmitResult();
    if (!c_.eventsEnabled) return WakeReason::NONE;
    if (!lostOutstanding_) lostSince_ = nowMs;
    lostOutstanding_ = true;
    rederive();
    const bool now = active() && pending_ == WakeReason::LOST;
    if (res && now) res->notify = true;
    return now ? WakeReason::LOST : WakeReason::NONE;
  }

  // A discarded automatic cue (or a recovered clock): ask for a prompt re-evaluation with the current position. Same capability check and the
  // same urgent policy as every other event.
  WakeReason requestReassess(uint32_t nowMs, SubmitResult* res = nullptr) {
    if (res) *res = SubmitResult();
    if (!active()) return WakeReason::NONE;
    const WakeReason r = raise(WakeReason::REASSESS, nowMs, true);
    if (res && r != WakeReason::NONE) res->notify = true;
    return r;
  }

  uint32_t waitMs(uint32_t nowMs) {
    refill(nowMs);
    uint32_t w = remaining(timerDue_, nowMs);
    if (healthy_) {
      if (protective_) { const uint32_t p = remaining(protectDue(), nowMs); if (p < w) w = p; }
      const uint32_t ev = evWait(nowMs);
      if (ev < w) w = ev;
    }
    if (haveSend_) {
      const uint32_t sp = remaining(lastSend_ + c_.minSpacingMs, nowMs);
      if (sp > w) w = sp;
    }
    return w;
  }

  WakeReason due(uint32_t nowMs) {
    if (waitMs(nowMs) != 0) return WakeReason::NONE;
    if (remaining(timerDue_, nowMs) == 0) return WakeReason::TIMER;
    if (healthy_ && evWait(nowMs) == 0) return pending_;
    return WakeReason::PROTECT;
  }

  // eventEnded: the caller (outside the lock) found that the body about to go out no longer shows what the pending MOVED event showed
  // (an excursion that ended before the send): counted, not replayed.
  void onSendStart(uint32_t nowMs, WakeReason why, bool eventEnded = false) {
    if (eventEnded && pending_ == WakeReason::MOVED) dropped_++;
    refill(nowMs);
    if (why == WakeReason::MOVED) credit_ = credit_ >= c_.bucketRefillMs ? credit_ - c_.bucketRefillMs : 0;
    if (isUrgent(why, pendingPriority_)) { haveUrgent_ = true; lastUrgent_ = nowMs; }
    haveSend_ = true; lastSend_ = nowMs;
    pending_ = WakeReason::NONE; pendingPriority_ = false;
    lostBodyInFlight_ = lostOutstanding_;
  }

  // An accepted reply. The caller evaluates the latest vetted fix against ref() at once and submit()s (see onFix / the sketch).
  void onReply(uint32_t nowMs, const WakeReply& rin, uint32_t intervalSec) {
    WakeReply r = rin;
    if (!r.classified) wakeClassify(c_, r);
    healthy_ = true; wifiDown_ = false; capable_ = r.policyV2;
    timerDue_ = nowMs + intervalSec * 1000u;
    protectSec_ = r.protectSec; protectJitter_ = r.protectJitterMs; prioSec_ = r.priorityPaceSec <= 3600u ? r.priorityPaceSec : 0u; protective_ = false;
    ref_.gen++;
    ref_.wantFirstFix = !r.good && !r.clockBlocked;
    ref_.usable = r.usable;
    if (r.usable) { ref_.lat = r.latE7; ref_.lon = r.lonE7; ref_.acc = r.accuracyM; ref_.d = r.distanceM; ref_.outside = r.outside; }
    if (lostBodyInFlight_) { lostOutstanding_ = false; lostBodyInFlight_ = false; }
    hadPending_ = pending_ != WakeReason::NONE;
    pending_ = WakeReason::NONE; pendingPriority_ = false;
    replyCheck_ = true;
    rederive();
  }

  // Any failed attempt, decided ATOMICALLY with the link generation the attempt began with. `linkGen_` counts every link event (down, up). A
  // failure is a link failure when the link was down, or no answer came and the link changed meanwhile. If the link is up again by now the wait
  // ends at once (the GOT_IP race, a drop and reconnect inside one POST); if it is still down the wait ends at the next link-up. A real server
  // answer is never a link failure.
  void onFailure(uint32_t nowMs, uint32_t waitSec, uint32_t jitterMs, FailKind kind, uint32_t attemptGen) {
    const bool changed = attemptGen != linkGen_;
    const bool linkFailure = kind == FailKind::LINK_DOWN || (kind == FailKind::NO_ANSWER && changed);
    const bool recovered = linkFailure && changed && linkUp_;
    healthy_ = false; wifiDown_ = linkFailure && !recovered;
    timerDue_ = recovered ? nowMs : nowMs + waitSec * 1000u + jitterMs;
    lostBodyInFlight_ = false;
    rederive();
  }
  void onLinkUp(uint32_t nowMs) {
    linkGen_++; linkUp_ = true;
    if (wifiDown_) { wifiDown_ = false; timerDue_ = nowMs; }
  }
  void onLinkDown() { linkGen_++; linkUp_ = false; }
  uint32_t linkGen() const { return linkGen_; }

  // A recovered clock with a usable fix: the next send is a properly timestamped position, now (the minimum spacing still applies).
  void expedite(uint32_t nowMs) { timerDue_ = nowMs; }

  WakeReason pending() const { return pending_; }
  bool pendingPriority() const { return pendingPriority_; }
  uint32_t pendingSinceMs() const { return pendingSince_; }
  bool healthy() const { return healthy_; }
  bool capable() const { return capable_; }
  bool lostOutstanding() const { return lostOutstanding_; }
  bool referenceUsable() const { return ref_.usable; }
  bool protective() const { return protective_; }
  uint32_t droppedEvents() const { return dropped_; }
  uint32_t creditMs() const { return credit_; }
  const WakeConfig& config() const { return c_; }

 private:
  static constexpr uint32_t kNever = 0xFFFFFFFFu;
  static uint32_t remaining(uint32_t t, uint32_t now) { return (int32_t)(t - now) <= 0 ? 0u : t - now; }
  static bool isUrgent(WakeReason r, bool priorityMoved) { return r == WakeReason::FIRST_FIX || r == WakeReason::LOST || r == WakeReason::REASSESS || (r == WakeReason::MOVED && priorityMoved); }
  bool active() const { return c_.eventsEnabled && capable_; }
  uint32_t stretchMs() const { return (protectSec_ * 1000u > c_.protectMs && protectSec_ <= 3600u) ? protectSec_ * 1000u : 0u; }
  uint32_t paceMs() const { const uint32_t s = stretchMs(); return s ? s : c_.protectMs; }
  uint32_t urgentIntervalMs() const { return prioSec_ ? prioSec_ * 1000u : c_.urgentMs; }

  uint32_t protectDue() const { return lastSend_ + paceMs() + protectJitter_; }   // from the START of the last send: the bound does not grow with the request time

  // A pending LOST is derived from the loss state, never stored on its own: whatever cleared `pending_` (a reply, a send), an outstanding loss comes back.
  void rederive() {
    if (lostOutstanding_ && active() && pending_ == WakeReason::NONE) { pending_ = WakeReason::LOST; pendingSince_ = lostSince_; pendingPriority_ = true; }
    if (!lostOutstanding_ && pending_ == WakeReason::LOST) { pending_ = WakeReason::NONE; pendingPriority_ = false; }
  }

  // ONE pacing rule. Ordinary MOVED: a token (or the protective deadline when the bucket is empty), and the cadence the server chose. URGENT events
  // (FIRST_FIX, LOST, REASSESS, breach-related MOVED): the first goes at once; later ones wait for the urgent interval (the server raises it for a
  // crowded farm), or for the ordinary cadence if that comes first. Flapping is coalesced because there is one pending slot.
  uint32_t evWait(uint32_t nowMs) const {
    if (pending_ == WakeReason::NONE) return kNever;
    uint32_t w = 0;
    if (pending_ == WakeReason::MOVED && credit_ < c_.bucketRefillMs) {
      const uint32_t bw = c_.bucketRefillMs - credit_;
      const uint32_t pw = remaining(protectDue(), nowMs);
      w = bw < pw ? bw : pw;
    }
    if (isUrgent(pending_, pendingPriority_)) {
      const uint32_t ord = remaining(lastSend_ + paceMs(), nowMs);
      const uint32_t ur = haveUrgent_ ? remaining(lastUrgent_ + urgentIntervalMs(), nowMs) : 0u;
      const uint32_t lim = ord < ur ? ord : ur;
      if (lim > w) w = lim;
    } else if (stretchMs()) {
      const uint32_t ord = remaining(lastSend_ + stretchMs(), nowMs);
      if (ord > w) w = ord;
    }
    return w;
  }

  void refill(uint32_t nowMs) {
    const uint32_t full = (uint32_t)c_.bucketCapacity * c_.bucketRefillMs;
    const uint32_t add = elapsedMs(nowMs, lastRefill_);
    lastRefill_ = nowMs;
    credit_ = (credit_ + add < credit_ || credit_ + add > full) ? full : credit_ + add;
  }

  WakeReason raise(WakeReason r, uint32_t nowMs, bool priority) {
    if (r == WakeReason::REASSESS) { if (pending_ == WakeReason::REASSESS) return WakeReason::NONE; }
    else if (!clockValid_ || pending_ != WakeReason::NONE) return WakeReason::NONE;
    pending_ = r; pendingSince_ = nowMs; pendingPriority_ = priority;
    return r;
  }

  WakeConfig c_;
  bool healthy_; uint32_t timerDue_;
  bool haveSend_; uint32_t lastSend_;
  uint32_t credit_, lastRefill_;
  WakeRef ref_; bool protective_; uint32_t protectSec_, protectJitter_; bool capable_; uint32_t prioSec_, lastUrgent_; bool haveUrgent_;
  WakeReason pending_; uint32_t pendingSince_; bool pendingPriority_, hadPending_, replyCheck_;
  bool clockValid_, wifiDown_, linkUp_; uint32_t linkGen_, dropped_;
  bool lostOutstanding_, lostBodyInFlight_; uint32_t lostSince_;
  bool haveVetted_; WakeFix vetted_; uint32_t fixGen_;
};

// Tracker + evaluation + planner, for host tests and the emulator (the sketch calls the pieces itself).
class WakeScheduler {
 public:
  explicit WakeScheduler(const WakeConfig& c = WakeConfig()) : c_(c), t_(c), p_(c) {}
  void reset(uint32_t nowMs, uint32_t firstDelayMs) { t_.reset(); p_.reset(nowMs, firstDelayMs); clock_ = false; notify_ = false; }

  WakeReason onFix(const WakeFix& f, uint32_t nowMs, bool clockValid) {
    clock_ = clockValid; notify_ = false;
    const FixEvent e = t_.feed(f, nowMs, clockValid);
    WakeReason out = WakeReason::NONE;
    if (t_.takeExpiredChange()) p_.publishFix(t_.last());
    if (e == FixEvent::LOST) {
      SubmitResult sr; out = p_.raiseLost(nowMs, clockValid, &sr); notify_ = notify_ || sr.notify;
    } else if (e == FixEvent::ACCEPTED) {
      for (int i = 0; i < 3; i++) {
        const uint32_t fg = p_.publishFix(t_.last());
        const WakeRef ref = p_.ref();
        const WakeEval ev = evalTrigger(c_, ref, t_.last());
        SubmitResult sr;
        const WakeReason r = p_.submit(ev, ref.gen, fg, nowMs, clockValid, &sr);
        if (!sr.stale) { out = r; notify_ = notify_ || sr.notify; break; }
      }
    }
    return out;
  }
  bool takeNotify() { const bool v = notify_; notify_ = false; return v; }
  uint32_t waitMs(uint32_t nowMs) { return p_.waitMs(nowMs); }
  WakeReason due(uint32_t nowMs) { return p_.due(nowMs); }
  void onSendStart(uint32_t nowMs, WakeReason why) {
    bool ended = false;
    if (p_.pending() == WakeReason::MOVED) {
      const WakeRef ref = p_.ref();
      ended = !t_.fresh(nowMs) || evalTrigger(c_, ref, t_.last()).reason == WakeReason::NONE;
    }
    p_.onSendStart(nowMs, why, ended);
  }
  WakeReason onReply(uint32_t nowMs, const WakeReply& rin, uint32_t intervalSec) {
    WakeReply r = rin; wakeClassify(c_, r);
    p_.onReply(nowMs, r, intervalSec);
    WakeReason out = WakeReason::NONE;
    for (int i = 0; i < 3; i++) {
      const WakeRef ref = p_.ref();
      const uint32_t fg = p_.fixGen();
      WakeEval ev;
      if (t_.fresh(nowMs)) ev = evalTrigger(c_, ref, t_.last());
      SubmitResult sr;
      out = p_.submit(ev, ref.gen, fg, nowMs, clock_, &sr);
      notify_ = notify_ || sr.notify;
      if (!sr.stale) break;
    }
    return out;
  }
  void onFailure(uint32_t nowMs, uint32_t waitSec, uint32_t jitterMs = 0, FailKind kind = FailKind::SERVER, uint32_t attemptGen = 0) { p_.onFailure(nowMs, waitSec, jitterMs, kind, attemptGen); }
  void onLinkUp(uint32_t nowMs) { p_.onLinkUp(nowMs); }
  void onLinkDown() { p_.onLinkDown(); }
  void expedite(uint32_t nowMs) { p_.expedite(nowMs); }
  WakeReason requestReassess(uint32_t nowMs) { SubmitResult sr; const WakeReason r = p_.requestReassess(nowMs, &sr); notify_ = notify_ || sr.notify; return r; }
  WakeBody body(uint32_t nowMs) const { return t_.body(nowMs); }
  const WakeFix& vetted() const { return t_.last(); }
  bool haveVetted() const { return t_.haveVetted(); }

  WakeReason pending() const { return p_.pending(); }
  bool pendingPriority() const { return p_.pendingPriority(); }
  uint32_t pendingSinceMs() const { return p_.pendingSinceMs(); }
  bool healthy() const { return p_.healthy(); }
  bool capable() const { return p_.capable(); }
  bool lostOutstanding() const { return p_.lostOutstanding(); }
  bool referenceUsable() const { return p_.referenceUsable(); }
  bool protective() const { return p_.protective(); }
  uint32_t droppedEvents() const { return p_.droppedEvents(); }
  uint32_t creditMs() const { return p_.creditMs(); }
  uint32_t linkGen() const { return p_.linkGen(); }
  const WakeConfig& config() const { return c_; }
  SendPlanner& planner() { return p_; }
  FixTracker& tracker() { return t_; }

 private:
  WakeConfig c_;
  FixTracker t_;
  SendPlanner p_;
  bool clock_ = false, notify_ = false;
};

}  // namespace qc
