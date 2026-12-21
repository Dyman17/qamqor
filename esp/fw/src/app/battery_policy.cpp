#include "battery_policy.h"
namespace qcfw {

BatteryState BatteryPolicy::update(uint16_t mv, bool underLoad) {
  if (underLoad) return st_;
  if (mv == 0) { if (st_ != BatteryState::CUTOFF) st_ = BatteryState::UNKNOWN; lowRun_ = 0; return st_; }
  const uint32_t h = t_.hysteresisMv;
  // raw state without hysteresis
  if (mv < t_.cutoffBelowMv) { if (lowRun_ < 3) lowRun_++; } else lowRun_ = 0;
  BatteryState raw = mv < t_.cutoffBelowMv ? (lowRun_ >= 3 ? BatteryState::CUTOFF : BatteryState::CRITICAL) : mv < t_.criticalBelowMv ? BatteryState::CRITICAL : mv < t_.lowBelowMv ? BatteryState::LOW : BatteryState::OK;
  if (st_ == BatteryState::UNKNOWN) { st_ = raw == BatteryState::CUTOFF ? BatteryState::CRITICAL : raw; return st_; }   // the first valid sample decides, no hysteresis reference exists
  if (st_ == BatteryState::CUTOFF) { if (mv > t_.cutoffResumeMv) st_ = raw == BatteryState::CUTOFF ? BatteryState::CRITICAL : raw; return st_; }
  if ((int)raw >= (int)st_) { st_ = raw; return st_; }                 // getting worse (or equal): immediately
  // getting better: one level at a time, only with hysteresis margin over the threshold that was crossed
  if (st_ == BatteryState::CRITICAL && mv >= t_.criticalBelowMv + h) st_ = raw == BatteryState::OK && mv >= t_.lowBelowMv + h ? BatteryState::OK : BatteryState::LOW;
  else if (st_ == BatteryState::LOW && mv >= t_.lowBelowMv + h) st_ = BatteryState::OK;
  return st_;
}

}  // namespace qcfw
