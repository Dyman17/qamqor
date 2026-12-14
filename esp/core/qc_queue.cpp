#include "qc_queue.h"

namespace qc {

bool TelemetryQueue::push(const Telemetry& t, uint32_t nowMs, Telemetry* stored) {
  expire(nowMs, false, 0);   // age >= 24 h goes first, so that a full ring of stale entries is not reported as overflow loss
  if (nextSeq_ > 0xFFFFu) { refused_++; return false; }
  Entry en; en.t = t; en.t.sampleBootId = bootId_; en.t.sampleSeq = (uint16_t)nextSeq_++; en.enqMs = nowMs;
  if (count_ == kQueueCapacity) { count_--; dropped_++; }   // overwrite the oldest
  e_[head_] = en; head_ = (head_ + 1) % kQueueCapacity; count_++; liveDue_ = true;
  if (stored) *stored = en.t;
  return true;
}

bool TelemetryQueue::rollover(uint32_t newSampleBootId) {
  if (nextSeq_ <= 0xFFFFu || newSampleBootId <= bootId_) return false;
  bootId_ = newSampleBootId; nextSeq_ = 0; rollovers_++;
  return true;
}

bool TelemetryQueue::pushWithRollover(CollarLink& link, const Telemetry& t, uint32_t nowMs, Telemetry* stored) {
  if (sampleIdExhausted()) {
    uint32_t id = 0;
    if (!link.reserveSampleBootId(&id) || !rollover(id)) { expire(nowMs, false, 0); refused_++; return false; }
  }
  return push(t, nowMs, stored);
}

void TelemetryQueue::expire(uint32_t nowMs, bool utcValid, uint32_t nowUtc) {
  while (count_ > 0) {
    const Entry& o = e_[(head_ + kQueueCapacity - count_) % kQueueCapacity];
    bool old = elapsedMs(nowMs, o.enqMs) / 1000u >= kQueueMaxAgeSec;
    if (!old && utcValid && (o.t.flags & TF_TIME_VALID) && nowUtc >= o.t.fixTime && nowUtc - o.t.fixTime >= kQueueMaxAgeSec) old = true;
    if (!old) break;   // oldest-first order: nothing newer can be older by monotonic age
    count_--; expired_++;
  }
  if (count_ == 0) liveDue_ = false;
}

const Telemetry* TelemetryQueue::peekOldest() const {
  return count_ ? &e_[(head_ + kQueueCapacity - count_) % kQueueCapacity].t : nullptr;
}
bool TelemetryQueue::popOldest() { if (!count_) return false; count_--; if (!count_) liveDue_ = false; return true; }
const Telemetry* TelemetryQueue::peekNewest() const { return count_ ? &e_[(head_ + kQueueCapacity - 1) % kQueueCapacity].t : nullptr; }

const Telemetry* TelemetryQueue::selectForUplink(bool liveUrgent) const {
  if (!count_) return nullptr;
  if (count_ == 1 || !liveDue_) return peekOldest();                        // rule 2 (a single entry is both oldest and newest)
  if (!liveUrgent && (uint8_t)(liveStreak_ + 1) >= kBacklogEvery) return peekOldest();   // rule 3
  return peekNewest();                                                      // rule 1
}

bool TelemetryQueue::popSelected(const Telemetry* picked) {
  if (!count_ || !picked) return false;
  if (picked == peekNewest()) {   // sent as the live sample
    count_--; head_ = (head_ + kQueueCapacity - 1) % kQueueCapacity;
    liveDue_ = false; if (liveStreak_ < 255) liveStreak_++;
    return true;
  }
  if (picked == peekOldest()) { count_--; liveStreak_ = 0; return true; }   // backlog pick: the live sample stays due
  return false;
}

}  // namespace qc
