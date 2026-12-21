// Wi-Fi + SNTP for the base (INet). Compile-only in this batch: not run on a board, Wi-Fi credentials storage is an open owner decision.
// The time is "synced" only after SNTP delivered a time newer than the build time (plan 4.6: no TLS without a clock).
#pragma once
#include "hal/http.h"

namespace qcfw {
class EspNet : public INet {
 public:
  // Starts the connection (non-blocking). The caller owns the strings only for the duration of the call.
  void begin(const char* ssid, const char* password);
  bool wifiUp() override;
  bool timeSynced() override;
  int8_t rssi() override;
  // UTC milliseconds from the system clock; 0 when not synced.
  uint64_t utcMs() const;
  void setBuildUtcSec(uint32_t s) { buildUtcSec_ = s; }
 private:
  bool sntpStarted_ = false; uint32_t buildUtcSec_ = 0;
};
}  // namespace qcfw
