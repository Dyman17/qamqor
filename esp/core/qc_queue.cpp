#include "qc_queue.h"

namespace qc {

bool TelemetryQueue::push(const Telemetry& t, uint32_t nowMs, Telemetry* stored) {
  if (nextSeq_ > 0xFFFFu) return false;
  Entry en; en.t = t; en.t.sampleBootId = bootId_; en.t.sampleSeq = (uint16_t)nextSeq_++; en.enqMs = nowMs;
  if (count_ == kQueueCapacity) { count_--; dropped_++; }   // overwrite the oldest
  e_[head_] = en; head_ = (head_ + 1) % kQueueCapacity; count_++;
  if (stored) *stored = en.t;
  return true;
}

void TelemetryQueue::expire(uint32_t nowMs, bool utcValid, uint32_t nowUtc) {
  while (count_ > 0) {
    const Entry& o = e_[(head_ + kQueueCapacity - count_) % kQueueCapacity];
    bool old = elapsedMs(nowMs, o.enqMs) / 1000u >= kQueueMaxAgeSec;
    if (!old && utcValid && (o.t.flags & TF_TIME_VALID) && nowUtc >= o.t.fixTime && nowUtc - o.t.fixTime >= kQueueMaxAgeSec) old = true;
    if (!old) break;   // oldest-first order: nothing newer can be older by monotonic age
    count_--; expired_++;
  }
}

const Telemetry* TelemetryQueue::peekOldest() const {
  return count_ ? &e_[(head_ + kQueueCapacity - count_) % kQueueCapacity].t : nullptr;
}
bool TelemetryQueue::popOldest() { if (!count_) return false; count_--; return true; }

}  // namespace qc
