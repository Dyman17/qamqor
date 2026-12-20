// HAL: per-task watchdog feeding. Portable.
#pragma once
#include <stdint.h>
namespace qcfw {
enum class WdtTask : uint8_t { APP, GUARD, RADIO, NET };
class IWatchdog {
 public:
  virtual ~IWatchdog() {}
  virtual void feed(WdtTask task) = 0;
};
}  // namespace qcfw
