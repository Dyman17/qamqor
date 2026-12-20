// Battery voltage -> qc::BatteryLevel (+ CUTOFF) with hysteresis. Portable. Fail-closed: CRITICAL until the first valid sample.
// CUTOFF needs 3 consecutive samples below the cutoff threshold (one noisy ADC reading must not put the collar to sleep).
// Thresholds are [Д] from the plan (reliability 1.4); they are no-load voltages, so samples taken under load (TX, actuators) are ignored.
#pragma once
#include "qc_governor.h"
namespace qcfw {

struct BatteryThresholds {
  uint16_t lowBelowMv = 3500;      // < : LOW   (3.35 .. 3.50 V band)
  uint16_t criticalBelowMv = 3350; // < : CRITICAL
  uint16_t cutoffBelowMv = 3100;   // < : CUTOFF (deep sleep)
  uint16_t cutoffResumeMv = 3200;  // CUTOFF is left only above this
  uint16_t hysteresisMv = 50;      // a better state needs this much margin
};
enum class BatteryState : uint8_t { OK, LOW, CRITICAL, CUTOFF };

class BatteryPolicy {
 public:
  explicit BatteryPolicy(const BatteryThresholds& t = BatteryThresholds()) : t_(t) {}
  // mv == 0 means "not measurable": treated as CRITICAL (signals off), never as OK. underLoad samples change nothing.
  BatteryState update(uint16_t mv, bool underLoad);
  BatteryState state() const { return st_; }
  qc::BatteryLevel level() const { return st_ == BatteryState::OK ? qc::BatteryLevel::OK : st_ == BatteryState::LOW ? qc::BatteryLevel::LOW : qc::BatteryLevel::CRITICAL; }
  bool cutoff() const { return st_ == BatteryState::CUTOFF; }
  bool lowBatteryFlag() const { return st_ != BatteryState::OK; }       // telemetry TF_LOW_BATT
 private:
  BatteryThresholds t_;
  BatteryState st_ = BatteryState::CRITICAL;
  uint8_t lowRun_ = 0;                  // consecutive samples below the cutoff threshold
};

}  // namespace qcfw
