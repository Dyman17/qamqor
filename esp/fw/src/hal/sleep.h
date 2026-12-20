// HAL: sleep. Portable. The caller must have asked SleepGate::maySleep() first; the implementation also re-checks that no actuator pin is high.
#pragma once
#include <stdint.h>
namespace qcfw {
enum class WakeCause : uint8_t { TIMER, RADIO_DIO1, USER_SW, OTHER };
class ISleep {
 public:
  virtual ~ISleep() {}
  // Light sleep: RAM kept, no reboot (decision D1 = A). Returns after at most maxMs.
  virtual WakeCause lightSleep(uint32_t maxMs) = 0;
  // Deep sleep (CUTOFF only): leaves by reset; does not return.
  virtual void deepSleep(uint32_t ms) = 0;
};
}  // namespace qcfw
