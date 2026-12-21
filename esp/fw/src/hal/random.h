// HAL: random numbers for protocol back-off (NOT for keys). Portable. Tests inject a seeded generator, the board uses esp_random().
#pragma once
#include <stdint.h>
namespace qcfw {
class IRandom {
 public:
  virtual ~IRandom() {}
  // Uniform value in [lo, hi] (inclusive). Callers guarantee lo <= hi.
  virtual uint32_t range(uint32_t lo, uint32_t hi) = 0;
};
}  // namespace qcfw
