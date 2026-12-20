// HAL: monotonic time. Portable. ms() wraps like millis() (use qc::elapsedMs for spans).
#pragma once
#include <stdint.h>
namespace qcfw {
class IClock {
 public:
  virtual ~IClock() {}
  virtual uint32_t ms() = 0;
  virtual uint64_t us() = 0;
};
}  // namespace qcfw
