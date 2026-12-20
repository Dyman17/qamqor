// HAL: sound and vibration. Portable. The implementation enforces a hard deadline of its own; stopAll() must always work.
// With unverified pins the implementation does nothing and start() returns false.
#pragma once
#include <stdint.h>
namespace qcfw {
enum class ActuatorKind : uint8_t { SOUND, VIBRATION };
class IActuators {
 public:
  virtual ~IActuators() {}
  virtual bool start(ActuatorKind kind, uint16_t durationMs, uint16_t toneHz) = 0;
  virtual void stopAll() = 0;
  virtual bool anyActive() = 0;
};
}  // namespace qcfw
