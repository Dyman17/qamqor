// GNSS liveness in a session (plan P3 rule 7). Portable. Fail-safe = silence.
//   * No accepted epoch for 3 s while the receiver is on: signals inhibited and stopAll() is requested (once per gap).
//   * No accepted epoch for 60 s in TRACK (powerCycleAfterMs != 0): the receiver is power cycled; the count is kept for diagnostics.
//   * The gap is measured from the last accepted epoch, or from session start when none arrived yet.
#pragma once
#include <stdint.h>
namespace qcfw {

constexpr uint32_t kGnssInhibitAfterMs = 3000, kGnssPowerCycleAfterMs = 60000;

struct GnssWatchVerdict { bool inhibit = true; bool stopActuators = false; bool powerCycle = false; };

class GnssWatch {
 public:
  void sessionStart(uint32_t nowMs) { lastMs_ = nowMs; stopped_ = false; cycled_ = false; on_ = true; }
  void sessionEnd() { on_ = false; }
  void epochAccepted(uint32_t nowMs) { lastMs_ = nowMs; stopped_ = false; cycled_ = false; }
  // powerCycleAfterMs 0 = never power cycle (intermittent sessions are bounded by the supervisor's fix timeouts).
  GnssWatchVerdict poll(uint32_t nowMs, uint32_t powerCycleAfterMs);
  // The application confirmed that it power cycled the receiver: the next gap is measured from now.
  void powerCycled(uint32_t nowMs) { lastMs_ = nowMs; stopped_ = false; cycled_ = false; cycles_++; }
  uint32_t gapMs(uint32_t nowMs) const { return (uint32_t)(nowMs - lastMs_); }
  uint32_t powerCycles() const { return cycles_; }
  bool active() const { return on_; }
 private:
  bool on_ = false, stopped_ = false, cycled_ = false; uint32_t lastMs_ = 0, cycles_ = 0;
};

}  // namespace qcfw
