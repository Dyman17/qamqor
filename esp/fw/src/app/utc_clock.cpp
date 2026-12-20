#include "utc_clock.h"
namespace qcfw {

bool UtcClock::setFromGnss(uint32_t utc, uint32_t nowMs) {
  uint64_t cand = utc; bool rolled = false;
  for (int k = 0; k < 3 && cand < build_; k++) { cand += UtcClock::kRolloverSec; rolled = true; }
  if (build_ == 0 || cand < build_ || cand > (uint64_t)build_ + kWindowSec || cand > 0xFFFFFFFFull) { rejected_++; return false; }
  if (have_ && timeValid(nowMs)) {
    const int64_t d = (int64_t)cand - (int64_t)utcSec(nowMs);
    if (d > (int64_t)kMaxJumpSec || d < -(int64_t)kMaxJumpSec) { rejected_++; return false; }
  }
  baseUtc_ = (uint32_t)cand; baseMs_ = nowMs; have_ = true; rolled_ = rolled;
  return true;
}

void UtcClock::tick(uint32_t nowMs) { if (have_ && (uint32_t)(nowMs - baseMs_) > kHoldoverMs) have_ = false; }

bool UtcClock::timeValid(uint32_t nowMs) const { return have_ && (uint32_t)(nowMs - baseMs_) <= kHoldoverMs; }

uint32_t UtcClock::utcSec(uint32_t nowMs) const {
  if (!timeValid(nowMs)) return 0;
  return baseUtc_ + (uint32_t)(nowMs - baseMs_) / 1000u;
}

}  // namespace qcfw
