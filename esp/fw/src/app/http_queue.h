// RAM ring of received samples waiting for the internet (plan 4.5, pilot: RAM only, a power cut loses the queue, and that is said in the README).
// 768 records x 64 B = 48 KiB, static (the object itself is placed by the caller as a static). Oldest first; on overflow the OLDEST goes
// (counted); a record older than 24 h is dropped (the server accepts ageSec only 0..86400); a record whose CRC16 fails is dropped (counted).
#pragma once
#include "base_bridge.h"

namespace qcfw {

constexpr size_t kQueueCap = 768;
constexpr uint32_t kMinSendGapMs = 500;    // <= 120 packets/min towards the server

class HttpQueue {
 public:
  struct Counters { uint32_t pushed = 0, droppedOverflow = 0, droppedOld = 0, droppedCorrupt = 0, sent = 0; };
  void clear() { head_ = 0; n_ = 0; }
  size_t size() const { return n_; }
  // Seals (CRC16) and appends. A full ring drops the oldest record first.
  void push(const SampleRec& r);
  // Oldest usable record at `nowMs`. Records that are too old or corrupt are dropped (counted) on the way. false = empty.
  // `nowUtcSec` = 0 when the clock is not usable (the age then falls back to the monotonic wait).
  bool front(uint32_t nowMs, uint32_t nowUtcSec, SampleRec* out);
  void pop();                                         // the head, unconditionally (tests, internal)
  // Removes the head ONLY when it is still the record that was sent (identity: code, bootId, seq, receivedMs). The queue is shared with the radio task:
  // while the HTTP request ran, the ring may have dropped the head (overflow); nothing else is ever removed by position.
  bool popIfFront(const SampleRec& sent);
  // The head went into a request whose result is unknown: its retries go as backfill (JS parity) and never carry acks.
  bool markFrontAttempted(const SampleRec& sent);
  bool markFrontOptRetried(const SampleRec& sent);   // the head keeps its place; only the one-resend flag is set (not ATTEMPTED: nothing was stored)
  void noteSent() { c_.sent++; }
  // Token spacing: false when the previous packet left less than kMinSendGapMs ago.
  bool mayStartSend(uint32_t nowMs) const { return !sentOnce_ || qc::elapsedMs(nowMs, lastSendMs_) >= kMinSendGapMs; }
  void markSendStart(uint32_t nowMs) { sentOnce_ = true; lastSendMs_ = nowMs; }
  const Counters& counters() const { return c_; }
  // Test hook: flips a bit in the i-th queued record (RAM corruption).
  void corruptForTest(size_t i);
 private:
  SampleRec ring_[kQueueCap];
  size_t head_ = 0, n_ = 0; Counters c_; bool sentOnce_ = false; uint32_t lastSendMs_ = 0;
};

}  // namespace qcfw
