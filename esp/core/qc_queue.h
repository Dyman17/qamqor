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
// Uplink selection (see TelemetryQueue::selectForUplink): every kBacklogEvery-th live-due opportunity goes to the backlog.
constexpr uint8_t kBacklogEvery = 4;

class TelemetryQueue {
 public:
  void init(uint32_t sampleBootId) {
    bootId_ = sampleBootId; nextSeq_ = 0; head_ = 0; count_ = 0; dropped_ = 0; expired_ = 0; refused_ = 0; rollovers_ = 0;
    liveDue_ = false; liveStreak_ = 0;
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
  const Telemetry* peekNewest() const;
  // WHICH sample one telemetry opportunity carries (the caller passes the result to buildUplink and, after a successful local
  // transmission, to popSelected). Rule, the same in lora-link.mjs:
  //  1. CURRENT STATE FIRST. "Live due" = a sample was pushed that has not been offered as the newest one yet. A live-due
  //     opportunity carries the NEWEST sample, so the position the server sees is as fresh as the radio allows, whatever backlog
  //     exists (the old oldest-first rule made every packet after a config transfer 300 s old for ever at a 60 s cadence).
  //  2. SPARE OPPORTUNITIES DRAIN THE BACKLOG, oldest first: an opportunity with nothing live due (config transfer lull, accelerated
  //     60 s uplinks while sampling is 300 s, a retry) sends the oldest entry.
  //  3. NO STARVATION OF HISTORY: when live is due on every opportunity (60 s sampling at a 60 s cadence) every kBacklogEvery-th
  //     one (4th) goes to the OLDEST entry instead, unless `liveUrgent` (the newest sample is an excursion / alert state: never
  //     delayed). The skipped live sample stays queued and is sent later as backlog, with its own identity and time.
  //  Backlog that cannot be sent is not silent: it ages out after 24 h (expired()) or is overwritten when the ring is full (dropped()).
  // A sample is only chosen here, never changed: identity (sampleBootId, sampleSeq), fixTime and flags stay as stored. nullptr = empty.
  const Telemetry* selectForUplink(bool liveUrgent = false) const;
  // Removes the sample returned by selectForUplink() (it must be the oldest or the newest entry) and updates the rule's state.
  bool popSelected(const Telemetry* picked);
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
  bool liveDue_ = false;       // a sample was pushed since the newest entry was last offered/sent as "live"
  uint8_t liveStreak_ = 0;     // live-due opportunities since the last backlog pick
};

}  // namespace qc
