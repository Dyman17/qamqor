// HAL: blocking wait. Portable. The app never calls delay(): it asks this interface (vTaskDelay on the board, virtual time in tests).
#pragma once
#include <stdint.h>
namespace qcfw {
class IWait {
 public:
  virtual ~IWait() {}
  virtual void waitMs(uint32_t ms) = 0;
};
}  // namespace qcfw
