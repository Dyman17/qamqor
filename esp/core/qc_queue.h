// Telemetry queue: fixed ring, 24 h expiry, oldest first, original sample identity preserved.
// RAM only here (flash-backed ring is a hardware task). Status: host-tested only.
#pragma once
#include "qc_lora.h"

namespace qc {

constexpr size_t kQueueCapacity = 512;
constexpr uint32_t kQueueMaxAgeSec = 86400;

class TelemetryQueue {
 public:
  void init(uint32_t sampleBootId) { bootId_ = sampleBootId; nextSeq_ = 0; head_ = 0; count_ = 0; dropped_ = 0; expired_ = 0; }
  // Assigns the permanent sample identity (bootId, seq). Returns false when the uint16 sample counter
  // is exhausted for this boot (no wrap: identity would collide) -- the sample is not stored.
  bool push(const Telemetry& t, uint32_t nowMs, Telemetry* stored = nullptr);
  // Drops entries >= 24 h old (monotonic age, and UTC age when both clocks are valid).
  void expire(uint32_t nowMs, bool utcValid, uint32_t nowUtc);
  const Telemetry* peekOldest() const;
  bool popOldest();
  size_t size() const { return count_; }
  uint32_t dropped() const { return dropped_; }
  uint32_t expired() const { return expired_; }
 private:
  struct Entry { Telemetry t; uint32_t enqMs; };
  uint32_t bootId_ = 0; uint32_t nextSeq_ = 0;
  Entry e_[kQueueCapacity];
  size_t head_ = 0, count_ = 0;   // oldest at (head_ + kQueueCapacity - count_)
  uint32_t dropped_ = 0, expired_ = 0;
};

}  // namespace qc
