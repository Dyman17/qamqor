// Telemetry queue: fixed ring, 24 h expiry, oldest first, original sample identity preserved.
// RAM only here (flash-backed ring is a hardware task). Status: host-tested only; not tested on hardware.
//
// Capacity: 1440 entries = 24 h at one sample per 60 s. NO thinning: every sample is kept as it is, or counted as lost.
// RAM: static allocation, sizeof(Entry) = 32 bytes (Telemetry 28 incl. padding + enqueue time 4; 4-byte alignment, as on
// ESP32 and on the host) => 1440 * 32 = 46080 bytes = 45 KiB, plus a few counters. The object must live in static storage
// (or be a global), never on a task stack. Headroom against the real board's free RAM is NOT verified on hardware.
#pragma once
#include "qc_link.h"
#include "qc_lora.h"

namespace qc {

constexpr size_t kQueueCapacity = 1440;
constexpr uint32_t kQueueMaxAgeSec = 86400;

class TelemetryQueue {
 public:
  void init(uint32_t sampleBootId) {
    bootId_ = sampleBootId; nextSeq_ = 0; head_ = 0; count_ = 0; dropped_ = 0; expired_ = 0; refused_ = 0; rollovers_ = 0;
  }
  // Assigns the permanent sample identity (sampleBootId, seq). Before inserting, drops every entry >= 24 h old
  // (monotonic age; counted as expired, not as lost). When the ring is still full the OLDEST entry is overwritten and
  // counted in dropped(). Returns false, stores nothing and counts refused() when the uint16 sample counter of the
  // current sampleBootId is exhausted (no wrap: the identity would collide): see rollover().
  bool push(const Telemetry& t, uint32_t nowMs, Telemetry* stored = nullptr);
  // True when push() would refuse because 65536 samples (about 45 days at 60 s) were taken under this sampleBootId.
  bool sampleIdExhausted() const { return nextSeq_ > 0xFFFFu; }
  // Continues under a NEW sampleBootId; samples already queued keep their original identity. Only valid when the
  // current id is exhausted, and only for an id strictly greater than the current one (ids come from the persisted,
  // read-back counter of CollarLink, which only increases). Returns false and changes nothing otherwise.
  bool rollover(uint32_t newSampleBootId);
  // push() that takes care of the rollover: when the sample id is exhausted it asks `link` for a fresh persisted id
  // (CollarLink::reserveSampleBootId). If that fails the sample is refused and counted, never stored under an old id.
  bool pushWithRollover(CollarLink& link, const Telemetry& t, uint32_t nowMs, Telemetry* stored = nullptr);
  // Drops entries >= 24 h old (monotonic age, and UTC age when both clocks are valid).
  void expire(uint32_t nowMs, bool utcValid, uint32_t nowUtc);
  const Telemetry* peekOldest() const;
  bool popOldest();
  size_t size() const { return count_; }
  uint32_t dropped() const { return dropped_; }      // lost to overflow (oldest overwritten)
  uint32_t expired() const { return expired_; }      // dropped for age >= 24 h
  uint32_t refused() const { return refused_; }      // not stored: sample id exhausted and no new id available
  uint32_t rollovers() const { return rollovers_; }
  uint32_t sampleBootId() const { return bootId_; }
 private:
  struct Entry { Telemetry t; uint32_t enqMs; };
  static_assert(sizeof(Telemetry) == 28 && sizeof(Entry) == 32, "queue entry size changed: re-check the RAM budget in the header comment");
  static_assert(sizeof(Entry) * kQueueCapacity <= 48u * 1024u, "queue RAM budget (48 KiB) exceeded");
  uint32_t bootId_ = 0; uint32_t nextSeq_ = 0;
  Entry e_[kQueueCapacity];
  size_t head_ = 0, count_ = 0;   // oldest at (head_ + kQueueCapacity - count_)
  uint32_t dropped_ = 0, expired_ = 0, refused_ = 0, rollovers_ = 0;
};

}  // namespace qc
