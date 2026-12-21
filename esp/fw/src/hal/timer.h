// HAL: one-shot hardware timer used as the first line of the actuator deadline (plan 2.6 / P3 rule 3). Portable.
// arm() schedules a callback (SignalExec::onTimer) from the timer context; cancel() is idempotent.
#pragma once
#include <stdint.h>
namespace qcfw {
class IOneShotTimer {
 public:
  virtual ~IOneShotTimer() {}
  virtual bool arm(uint32_t ms) = 0;   // false = the timer could not be created / started: the caller must NOT start the actuator
  virtual void cancel() = 0;
};
}  // namespace qcfw
