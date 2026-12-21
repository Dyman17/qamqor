// Base status display (IDisplay). Compile-only stub in this batch: it keeps the last status and draws nothing; the own SSD1306 driver (decision D12)
// and the OLED pins are open (kPinsVerified == false). Never shows a secret.
#pragma once
#include "hal/display.h"

namespace qcfw {
class EspDisplay : public IDisplay {
 public:
  void status(const BaseStatus& s) override { last_ = s; }
  const BaseStatus& last() const { return last_; }
 private:
  BaseStatus last_;
};
}  // namespace qcfw
