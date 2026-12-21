// Chip-temperature gate (decision D10, 2026-12-21; numbers provisional until the bench). Portable.
//   * The sensor only INHIBITS signals (tempOk = false). It is the silicon temperature, not the cell: it is never called cell protection.
//   * Window -10..+50 C with 3 C hysteresis. NaN, a value outside -40..+85 or a jump > 10 C between adjacent readings: tempOk = false.
//   * A reading is taken >= 5 s after wake and >= 2 s after the end of a TX (self-heating, supply dip), never during TX.
//   * The same value to 0.1 C for 24 h: diagnostics only (stuckDiagnostic()), tempOk is not changed by it.
// tempOk is false until the first valid reading inside the window.
#pragma once
#include <stdint.h>
namespace qcfw {

struct TempParams {
  float minC = -10.0f, maxC = 50.0f, hysteresisC = 3.0f;
  float absMinC = -40.0f, absMaxC = 85.0f, maxJumpC = 10.0f;
  uint32_t minAfterWakeMs = 5000, minAfterTxMs = 2000, stuckMs = 24u * 3600u * 1000u;
};

class TempPolicy {
 public:
  explicit TempPolicy(const TempParams& p = TempParams()) : p_(p) {}
  // May a reading be taken now? txEndMs is the end of the last TX (valid only when haveTx), wakeMs the start of this wake period.
  bool mayRead(uint32_t nowMs, uint32_t wakeMs, bool txActive, bool haveTx, uint32_t txEndMs) const;
  // Feed one reading (NaN allowed). Updates tempOk().
  void update(float celsius, uint32_t nowMs);
  // The sensor could not be read at all.
  void readFailed() { ok_ = false; haveLast_ = false; }
  bool tempOk() const { return ok_; }
  bool stuckDiagnostic() const { return stuck_; }
  bool haveReading() const { return haveLast_; }
  float lastC() const { return last_; }
 private:
  TempParams p_;
  bool ok_ = false, haveLast_ = false, stuck_ = false, haveSame_ = false;
  float last_ = 0;
  int32_t sameTenth_ = 0; uint32_t sameSinceMs_ = 0;
};

}  // namespace qcfw
