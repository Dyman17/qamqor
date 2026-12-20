#include "supervisor.h"
namespace qcfw {
SupVerdict Supervisor::check(const SupState& s, uint32_t nowMs) {
  SupVerdict v;
  if (!s.initialised) { v.fault = SupFault::NOT_INITIALISED; return v; }
  if ((uint32_t)(nowMs - s.cycleStartMs) > kTCycleMaxMs) v.fault = SupFault::CYCLE_TIMEOUT;
  else if (s.gnssOn && (uint32_t)(nowMs - s.gnssOnSinceMs) > (s.gnssCold ? kTFixMaxColdMs : kTFixMaxWarmMs)) v.fault = SupFault::GNSS_FIX_TIMEOUT;
  else if (s.txActive && (uint32_t)(nowMs - s.txStartMs) > kTTxTotalMs) v.fault = SupFault::TX_TIMEOUT;
  else v.fault = SupFault::NONE;
  return v;
}
}  // namespace qcfw
