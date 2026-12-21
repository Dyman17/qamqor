#include "app/track_policy.h"
#include <math.h>
namespace qcfw {

PolicyOut TrackPolicy::decide(const PolicyIn& in) {
  PolicyOut o;
  if (in.battery == BatteryState::CRITICAL || in.battery == BatteryState::CUTOFF) {   // beacon only
    o.mode = TrackMode::CRITICAL; o.periodMs = p_.criticalBeaconMs; o.epochs = 0; o.gnssOn = false; o.protectionWeak = true; latched_ = false; exitRun_ = 0;
    return o;
  }
  if (!in.fenceUsable || in.signalsInhibited || in.manual) {
    o.mode = TrackMode::NO_PROTECTION; o.periodMs = p_.noProtectionPeriodMs; o.epochs = 1;
    o.protectionWeak = in.fenceUsable && !in.manual;      // a fence exists but is not trusted now (inhibited), "no fence" or MANUAL is not a weakening
    latched_ = false; exitRun_ = 0;
    return o;
  }
  if (in.battery == BatteryState::LOW || in.battery == BatteryState::UNKNOWN) {
    o.mode = TrackMode::LOW_POWER; o.periodMs = p_.lowPeriodMs; o.epochs = p_.approachEpochs; o.protectionWeak = true; latched_ = false; exitRun_ = 0;
    return o;
  }
  const bool distOk = in.distKnown && in.inwardM == in.inwardM && fabsf(in.inwardM) < p_.absurdDistM;
  const float d = distOk ? in.inwardM : -1.0f;            // not believed: treated as "at / outside the border" = most cautious
  const bool outsideOrUnknown = !distOk || d < 0.0f;
  const bool trigger = outsideOrUnknown || in.zoneNotGreen || d <= p_.trackEnterM;
  bool wantTrack;
  if (trigger) { latched_ = true; exitRun_ = 0; wantTrack = true; }
  else if (latched_) {                                    // hysteresis: leave only after trackExitM on exitEpochs consecutive epochs
    if (d >= p_.trackExitM) { exitRun_++; if (exitRun_ >= p_.exitEpochs) { latched_ = false; exitRun_ = 0; wantTrack = false; } else wantTrack = true; }
    else { exitRun_ = 0; wantTrack = true; }
  } else wantTrack = false;
  // the nominal period of what the distance asks for (a continuous TRACK asks for the fastest sessions there are)
  uint32_t nominal; TrackMode nomMode; uint8_t epochs = p_.approachEpochs;
  if (wantTrack) { nominal = p_.minPeriodMs; nomMode = TrackMode::TRACK; }
  else if (d <= p_.deepEnterM) {
    float per = (d - p_.dSafeM) / (p_.vPlanMps > 0.01f ? p_.vPlanMps : 0.01f) * 1000.0f;
    nominal = per < (float)p_.minPeriodMs ? p_.minPeriodMs : per > (float)p_.maxPeriodMs ? p_.maxPeriodMs : (uint32_t)per;
    if (in.stationary && !in.zoneNotGreen) { nominal *= 2u; if (nominal > p_.stationaryMaxPeriodMs) nominal = p_.stationaryMaxPeriodMs; }
    nomMode = TrackMode::APPROACH;
  } else { nominal = in.profile == Profile::SHEEP ? p_.deepPeriodSheepMs : p_.deepPeriodCowMs; nomMode = TrackMode::DEEP; epochs = 1; }
  if (in.budgetEmpty) {                                   // D15: an empty budget = sessions at the pace the bucket refills
    const uint32_t sess = in.sessionMs ? in.sessionMs : p_.defaultSessionMs;
    const uint32_t pm = in.paceMicro ? in.paceMicro : 1u;
    uint64_t pace = (uint64_t)sess * 1000000ull / pm;
    if (pace < p_.paceMinPeriodMs) pace = p_.paceMinPeriodMs;
    if (pace > p_.paceMaxPeriodMs) pace = p_.paceMaxPeriodMs;
    if (pace > nominal || nomMode == TrackMode::TRACK) {   // a continuous TRACK is never possible with an empty budget
      o.mode = TrackMode::EXHAUSTED; o.periodMs = (uint32_t)(pace > nominal ? pace : nominal); o.epochs = p_.approachEpochs; o.sysState = qc::SysState::EVAL; o.protectionWeak = true;
      return o;
    }
  }
  if (in.budgetLow && !in.budgetEmpty && nomMode != TrackMode::TRACK) {   // review item 4: routine GREEN sessions must not drain the burst reserve
    const uint32_t sess = in.sessionMs ? in.sessionMs : p_.defaultSessionMs;
    const uint64_t pm = (uint64_t)(in.paceMicro ? in.paceMicro : 1u) * p_.reservePacePct / 100u;
    uint64_t pace = pm ? (uint64_t)sess * 1000000ull / pm : p_.paceMaxPeriodMs;
    if (pace > p_.paceMaxPeriodMs) pace = p_.paceMaxPeriodMs;
    if (pace > nominal) { o.mode = nomMode; o.periodMs = (uint32_t)pace; o.epochs = epochs; o.sysState = qc::SysState::EVAL; o.protectionWeak = nomMode == TrackMode::APPROACH; return o; }
  }
  if (nomMode == TrackMode::TRACK) { o.mode = TrackMode::TRACK; o.periodMs = 0; o.epochs = 0; o.continuous = true; o.sysState = qc::SysState::TRACK; return o; }
  o.mode = nomMode; o.periodMs = nominal; o.epochs = epochs; o.sysState = qc::SysState::EVAL;
  return o;
}

uint32_t TrackPolicy::uplinkEveryMs(TrackMode m, uint32_t pollMs) const {
  if (m == TrackMode::CRITICAL) return p_.criticalBeaconMs;
  if (m == TrackMode::TRACK) return p_.trackUplinkMs;   // "at most every 120 s": the TRACK cadence is exactly this, never faster
  return pollMs;
}

}  // namespace qcfw
