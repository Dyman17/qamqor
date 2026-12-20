// HAL: base status display (own minimal SSD1306 driver, decision D12, later phase). Portable. Never shows secrets.
#pragma once
#include <stdint.h>
namespace qcfw {
struct BaseStatus {
  bool wifiUp = false;
  bool serverOk = false;
  uint8_t collarsHeard = 0;
  uint16_t queueDepth = 0;
  uint32_t lastUplinkAgeSec = 0;
  uint8_t errorCode = 0;     // 0 = none
};
class IDisplay {
 public:
  virtual ~IDisplay() {}
  virtual void status(const BaseStatus& s) = 0;
};
}  // namespace qcfw
