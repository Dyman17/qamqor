#include "qc_zone_filter.h"
#include <math.h>

namespace qc {

namespace {
uint8_t rankOf(Zone z) { return (uint8_t)z; }  // GREEN0 YELLOW1 ORANGE2 RED3 ESCAPE4
Zone zoneOf(uint8_t r) { return (Zone)r; }
}  // namespace

void ZoneFilter::reset() {
  haveLast_ = false; haveQuar_ = false; confirmedRank_ = 0; haveConfirmed_ = false;
  worseCount_ = 0; worseMin_ = 0; betterCount_ = 0; betterMax_ = 0; streak_ = 0; nonEscapeRun_ = 0;
}



static float distM(const Fix& a, const Fix& b) {
  const int64_t dlat = (int64_t)a.latE7 - (int64_t)b.latE7;
  const int64_t dlon = (int64_t)a.lonE7 - (int64_t)b.lonE7;
  const double latMid = ((double)a.latE7 + (double)b.latE7) * 0.5e-7 * 3.14159265358979323846 / 180.0;
  const double dy = (double)dlat * 0.011119492664455873;
  const double dx = (double)dlon * 0.011119492664455873 * cos(latMid);
  return (float)sqrt(dx * dx + dy * dy);
}

// true when the move a->b is physically plausible (<= maxSpeed over dt, with accuracy tolerance)
static bool plausible(const Fix& a, const Fix& b, float maxSpeedMps) {
  const float dt = (float)(b.fixMs - a.fixMs) * 0.001f;   // wrap-safe; b is later than a
  const float allowed = maxSpeedMps * dt + a.accuracyM + b.accuracyM;
  return distM(a, b) <= allowed;
}

void ZoneFilter::accept(const Fix& f, uint32_t, const Geofence& fence, ZoneDecision* out) {
  haveLast_ = true; last_ = f;
  const GeoEval e = fence.evaluate(f.latE7, f.lonE7, f.accuracyM, f.speedKmh);
  out->verdict = FixVerdict::ACCEPTED;
  out->signedM = e.signedM;
  Zone raw = e.zone;
  // |d| < accuracy: an uncertain fix must never raise the zone to RED (cap at ORANGE).
  if (raw == Zone::RED && e.distM < f.accuracyM) { raw = Zone::ORANGE; out->uncertainCapped = true; }
  out->rawZone = raw;
  const uint8_t r = rankOf(raw);
  if (!haveConfirmed_) {
    // First accepted fix after reset: start at GREEN and require full confirmation to escalate.
    haveConfirmed_ = true; confirmedRank_ = 0;
  }
  // pessimistic rank: the animal pushed h metres toward "worse"; de-escalation needs even that to be better
  const float s = e.signedM;
  const Zone better = classifySigned(s - cfg_.hysteresisM, f.speedKmh, ZoneThresholds());
  const uint8_t br = rankOf(better);

  if (r > confirmedRank_) {
    betterCount_ = 0;
    if (worseCount_ == 0) worseMin_ = r; else if (r < worseMin_) worseMin_ = r;
    if (worseCount_ < 255) worseCount_++;
    if (worseCount_ >= cfg_.confirmWorse) {
      confirmedRank_ = worseMin_; worseCount_ = 0; streak_ = cfg_.confirmWorse;
    } else if (streak_ > 0) {
      streak_ = 0;  // escalation under way but not confirmed: no signal
    }
  } else if (r < confirmedRank_ && br < confirmedRank_) {
    worseCount_ = 0;
    if (betterCount_ == 0) betterMax_ = br; else if (br > betterMax_) betterMax_ = br;
    if (betterCount_ < 255) betterCount_++;
    streak_ = 0;
    if (betterCount_ >= cfg_.confirmBetter) {
      confirmedRank_ = betterMax_; betterCount_ = 0; streak_ = cfg_.confirmBetter;
    }
  } else {
    worseCount_ = 0; betterCount_ = 0;
    if (r >= confirmedRank_) { if (streak_ < 255) streak_++; }
    else streak_ = 0;  // raw better but not enough hysteresis: not consistent with confirmed
  }
  // ANIMAL SAFETY: an escaping (panicking) animal never gets a signal. confirmedRank_ is the MINIMUM of the
  // consecutive worse fixes, so Y,O,E confirms YELLOW while the latest fix is ESCAPE, and a confirmed
  // YELLOW/ORANGE/RED keeps its streak through later ESCAPE fixes. Therefore: a raw-ESCAPE fix is never
  // eligible (immediately, no confirmation wait), and it restarts the run: after it, confirmWorse
  // consecutive NON-ESCAPE accepted fixes are needed again (nonEscapeRun_) before any signal.
  // A rejected fix also restarts the run (see update()).
  if (r == 4) { nonEscapeRun_ = 0; streak_ = 0; }
  else if (nonEscapeRun_ < 255) nonEscapeRun_++;
  out->confirmed = zoneOf(confirmedRank_);
  // confirmations can never exceed the consecutive non-ESCAPE run: E,E,Y confirms YELLOW (minimum of the worse
  // fixes) with streak 3, but only ONE of those fixes was non-ESCAPE. Either this cap or signalEligible alone
  // keeps such a state from reaching a signal.
  out->confirmations = streak_ < nonEscapeRun_ ? streak_ : nonEscapeRun_;
  out->signalEligible = r != 4 && nonEscapeRun_ >= cfg_.confirmWorse &&
                        (confirmedRank_ >= 1 && confirmedRank_ <= 3) && streak_ >= cfg_.confirmWorse;
  if ((confirmedRank_ == 1 || confirmedRank_ == 2) && !(f.accuracyM <= cfg_.maxAccuracyYellowOrangeM)) out->signalEligible = false;
}

ZoneDecision ZoneFilter::update(const Fix& f, uint32_t nowMs, const Geofence& fence) {
  ZoneDecision out;
  out.confirmed = haveConfirmed_ ? zoneOf(confirmedRank_) : Zone::UNKNOWN;
  out.confirmations = streak_;
  auto reject = [&](FixVerdict v) {
    out.verdict = v; out.signalEligible = false; out.confirmations = 0;
    worseCount_ = 0; betterCount_ = 0; streak_ = 0; nonEscapeRun_ = 0;   // "N consecutive": a rejected fix breaks every run
    return out;
  };
  if (!fence.valid()) { reset(); out.confirmed = Zone::UNKNOWN; out.confirmations = 0; return reject(FixVerdict::NO_FENCE); }   // no fence: nothing earned on an earlier one may survive
  if (!f.valid || f.predicted) return reject(FixVerdict::REJ_INVALID);
  if (f.sats < cfg_.minSats) return reject(FixVerdict::REJ_SATS);
  if (!(f.hdop <= cfg_.maxHdop)) return reject(FixVerdict::REJ_HDOP);
  if (!(f.accuracyM <= cfg_.maxAccuracyM)) return reject(FixVerdict::REJ_ACCURACY);
  if (elapsedMs(nowMs, f.fixMs) > cfg_.maxFixAgeMs || (int32_t)(f.fixMs - nowMs) > 0) return reject(FixVerdict::REJ_STALE);

  if (haveLast_) {
    // fix must be later than last accepted for the implied speed to mean anything
    if ((int32_t)(f.fixMs - last_.fixMs) <= 0) return reject(FixVerdict::REJ_STALE);
    if (!plausible(last_, f, cfg_.maxSpeedMps)) {
      if (haveQuar_ && (int32_t)(f.fixMs - quar_.fixMs) > 0 && plausible(quar_, f, cfg_.maxSpeedMps)) {
        // the jump is confirmed by the next fix: the new place is real
        last_ = quar_; haveQuar_ = false;
        accept(f, nowMs, fence, &out);
        return out;
      }
      quar_ = f; haveQuar_ = true;
      return reject(FixVerdict::QUARANTINED);
    }
    haveQuar_ = false;  // consistent with the old trajectory: quarantined fix (if any) is dropped
  }
  accept(f, nowMs, fence, &out);
  return out;
}

ZoneDecision ZoneFilter::update(const Fix& f, uint32_t nowMs, const Geofence& fence, uint32_t configGeneration) {
  if (!genKnown_ || gen_ != configGeneration) { reset(); gen_ = configGeneration; genKnown_ = true; }
  return update(f, nowMs, fence);
}

}  // namespace qc
