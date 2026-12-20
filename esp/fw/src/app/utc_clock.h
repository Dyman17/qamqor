// UTC from GNSS plus the monotonic clock. Portable. "No fix, no time": time is never invented, and it expires after a holdover.
// timeValid rules [Д]: not earlier than BUILD_UTC, not later than BUILD_UTC + 10 years; a GPS week rollover (receivers that
// report a date 1024 weeks too early) is corrected by adding 1024 weeks up to 3 times, and only if the result lands in the window.
#pragma once
#include <stdint.h>
namespace qcfw {

class UtcClock {
 public:
  static constexpr uint32_t kWeekSec = 604800u;
  static constexpr uint32_t kRolloverSec = 1024u * kWeekSec;            // 1024 weeks
  static constexpr uint32_t kWindowSec = 10u * 365u * 86400u + 3u * 86400u;   // about 10 years
  static constexpr uint32_t kHoldoverMs = 24u * 3600u * 1000u;          // [Д] extrapolate at most 24 h after the last GNSS time
  static constexpr uint32_t kMaxJumpSec = 86400u;                       // a new GNSS time further than this from the extrapolation is refused

  explicit UtcClock(uint32_t buildUtcSec = 0) : build_(buildUtcSec) {}
  // false: refused (before build time, beyond the window, not corrected by a rollover, or an implausible jump). State unchanged.
  bool setFromGnss(uint32_t utcSec, uint32_t nowMs);
  bool timeValid(uint32_t nowMs) const;
  // Call regularly (every loop). Drops the time once the holdover is exceeded, so the 32-bit millis wrap (49.7 days) can never make an
  // old time look valid again.
  void tick(uint32_t nowMs);
  // 0 when !timeValid. Never extrapolates past the holdover.
  uint32_t utcSec(uint32_t nowMs) const;
  bool rolloverCorrected() const { return rolled_; }
  uint32_t rejected() const { return rejected_; }
 private:
  uint32_t build_;
  bool have_ = false, rolled_ = false;
  uint32_t baseUtc_ = 0, baseMs_ = 0, rejected_ = 0;
};

}  // namespace qcfw
