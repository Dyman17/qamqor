#include "app/gnss_watch.h"
namespace qcfw {

GnssWatchVerdict GnssWatch::poll(uint32_t nowMs, uint32_t powerCycleAfterMs) {
  GnssWatchVerdict v;
  if (!on_) return v;                                    // not tracking a session: nothing to trust, inhibit stays true
  const uint32_t gap = (uint32_t)(nowMs - lastMs_);
  v.inhibit = gap >= kGnssInhibitAfterMs;
  if (v.inhibit && !stopped_) { v.stopActuators = true; stopped_ = true; }
  if (powerCycleAfterMs && gap >= powerCycleAfterMs && !cycled_) { v.powerCycle = true; cycled_ = true; }
  return v;
}

}  // namespace qcfw
