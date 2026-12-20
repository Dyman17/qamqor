// HAL: battery voltage (ADC, no fuel gauge in v1, decision D9). Portable.
#pragma once
#include <stdint.h>
namespace qcfw {
class IBattery {
 public:
  virtual ~IBattery() {}
  virtual uint16_t millivolts() = 0;     // 0 = not measurable
  virtual bool chargerPresent() = 0;
};
}  // namespace qcfw
