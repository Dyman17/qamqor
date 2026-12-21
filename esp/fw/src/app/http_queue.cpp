#include "http_queue.h"
#include <string.h>

namespace qcfw {

void HttpQueue::push(const SampleRec& r) {
  if (n_ == kQueueCap) { head_ = (head_ + 1) % kQueueCap; n_--; c_.droppedOverflow++; }
  SampleRec s = r; sampleSeal(&s);
  ring_[(head_ + n_) % kQueueCap] = s; n_++; c_.pushed++;
}

static bool same(const SampleRec& a, const SampleRec& b) { return a.code == b.code && a.bootId == b.bootId && a.seq == b.seq && a.receivedMs == b.receivedMs; }

bool HttpQueue::front(uint32_t nowMs, uint32_t nowUtcSec, SampleRec* out) {
  while (n_) {
    const SampleRec& r = ring_[head_];
    if (!sampleVerify(r)) { head_ = (head_ + 1) % kQueueCap; n_--; c_.droppedCorrupt++; continue; }
    const int32_t known = sampleAgeSec(r, nowMs, nowUtcSec);
    const uint64_t age = known >= 0 ? (uint64_t)known : (uint64_t)(qc::elapsedMs(nowMs, r.receivedMs) / 1000u);   // unknown age: only the wait counts
    if (age >= kMaxSampleAgeSec) { head_ = (head_ + 1) % kQueueCap; n_--; c_.droppedOld++; continue; }
    *out = r; return true;
  }
  return false;
}

bool HttpQueue::popIfFront(const SampleRec& sent) { if (n_ && same(ring_[head_], sent)) { pop(); return true; } return false; }
bool HttpQueue::markFrontAttempted(const SampleRec& sent) {
  if (!n_ || !same(ring_[head_], sent)) return false;
  ring_[head_].flags |= SampleRec::ATTEMPTED; sampleSeal(&ring_[head_]); return true;
}

bool HttpQueue::markFrontOptRetried(const SampleRec& sent) {
  if (!n_ || !same(ring_[head_], sent)) return false;
  ring_[head_].flags |= SampleRec::OPT_RETRIED; sampleSeal(&ring_[head_]); return true;
}

void HttpQueue::pop() { if (n_) { head_ = (head_ + 1) % kQueueCap; n_--; } }

void HttpQueue::corruptForTest(size_t i) { if (i < n_) ring_[(head_ + i) % kQueueCap].seq ^= 1; }

}  // namespace qcfw
