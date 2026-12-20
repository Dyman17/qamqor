// L5 application supervisor: hard time limits of one collar cycle. Pure function, portable, host-tested.
// SAFETY: in qc::GovInputs, safeFlag == true means DENY (Deny::SAFE). Any supervisor fault, and a supervisor that was never fed
// valid state, therefore yields safeFlag = true. Use SupVerdict::applyTo() so nobody inverts it by mistake.
#pragma once
#include "qc_governor.h"
namespace qcfw {

constexpr uint32_t kTFixMaxWarmMs = 60u * 1000u;     // [Д] plan 2.6 (reliability 1.3.2)
constexpr uint32_t kTFixMaxColdMs = 300u * 1000u;
constexpr uint32_t kTCycleMaxMs = 420u * 1000u;
constexpr uint32_t kTTxTotalMs = 6u * 1000u;         // corrected from 5 s by the plan review

enum class SupFault : uint8_t { NONE = 0, NOT_INITIALISED, GNSS_FIX_TIMEOUT, CYCLE_TIMEOUT, TX_TIMEOUT };

struct SupState {
  bool initialised = false;       // set by the application once it fills the state; default = not valid = fault
  uint32_t cycleStartMs = 0;      // start of the current GNSS/communication cycle
  bool gnssOn = false;            // GNSS powered and waiting for a fix
  bool gnssCold = false;          // cold start: longer fix limit
  uint32_t gnssOnSinceMs = 0;
  bool txActive = false;          // a transmit window is in progress
  uint32_t txStartMs = 0;
};

struct SupVerdict {
  SupFault fault = SupFault::NOT_INITIALISED;
  bool ok() const { return fault == SupFault::NONE; }
  // safeFlag semantics of the core: true = deny. A fault can only ever raise it.
  void applyTo(qc::GovInputs* in) const { if (!ok()) in->safeFlag = true; }   // never lowers the flag: other causes (boot loop) may have raised it
};

struct Supervisor {
  // Stateless check. A CYCLE_TIMEOUT disappears by itself when the application starts the next cycle (cycleStartMs moves), so the
  // caller that feeds safeFlag MUST use SupervisorLatch (below), not this function directly.
  static SupVerdict check(const SupState& s, uint32_t nowMs);
};

// Keeps the FIRST fault until clear() (called by the application only after it has put the system in its safe state and logged it).
class SupervisorLatch {
 public:
  SupVerdict update(const SupState& s, uint32_t nowMs) {
    const SupVerdict v = Supervisor::check(s, nowMs);
    if (latched_.ok() && !v.ok()) latched_ = v;
    return latched_.ok() ? v : latched_;
  }
  void clear() { latched_.fault = SupFault::NONE; }
  bool latched() const { return !latched_.ok(); }
 private:
  SupVerdict latched_ = [] { SupVerdict v; v.fault = SupFault::NONE; return v; }();
};

}  // namespace qcfw
