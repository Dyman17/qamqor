#include "app/temp_policy.h"
#include <math.h>
namespace qcfw {

bool TempPolicy::mayRead(uint32_t nowMs, uint32_t wakeMs, bool txActive, bool haveTx, uint32_t txEndMs) const {
  if (txActive) return false;
  if ((uint32_t)(nowMs - wakeMs) < p_.minAfterWakeMs) return false;
  if (haveTx && (uint32_t)(nowMs - txEndMs) < p_.minAfterTxMs) return false;
  return true;
}

void TempPolicy::update(float c, uint32_t nowMs) {
  if (!(c == c) || isinf(c) || c < p_.absMinC || c > p_.absMaxC) { ok_ = false; haveLast_ = false; haveSame_ = false; stuck_ = false; return; }
  const bool jump = haveLast_ && fabsf(c - last_) > p_.maxJumpC;
  last_ = c; haveLast_ = true;
  // stuck sensor diagnostics: identical value to 0.1 C for the whole window
  const int32_t tenth = (int32_t)lroundf(c * 10.0f);
  if (!haveSame_ || tenth != sameTenth_) { sameTenth_ = tenth; sameSinceMs_ = nowMs; haveSame_ = true; stuck_ = false; }
  else if ((uint32_t)(nowMs - sameSinceMs_) >= p_.stuckMs) stuck_ = true;
  if (jump) { ok_ = false; return; }
  if (ok_) { if (c < p_.minC || c > p_.maxC) ok_ = false; }
  else if (c >= p_.minC + p_.hysteresisC && c <= p_.maxC - p_.hysteresisC) ok_ = true;
}

}  // namespace qcfw
