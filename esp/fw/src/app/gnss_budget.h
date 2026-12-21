// GNSS-seconds budget (decision D15 as replaced on 2026-12-21; ALL numbers provisional until the bench T-G1..T-G3, B1). Portable.
//   * EVERY second the GNSS receiver is powered is charged, in every mode, with or without a fix (the old "TRACK seconds" counter is gone).
//   * It is a token bucket in "GNSS seconds": refill cow 2.75 h/day = 9900 s/day, sheep 10000 s/day (about 2.8 h; provisional, holds 14 days on 2450 mAh at 50 mA), burst reserve (capacity) 1800 s.
//   * The state is PERSISTED (RTC_NOINIT record + a copy in qcnv every >= 600 powered seconds): a reboot or a power cycle does not refill it.
//   * Time base: the powered-seconds counter shared with BootLoopGuard (BootLoopRecord::runSec): it counts light sleep and does not advance in the
//     deep sleep of CUTOFF (a lower bound), it never needs UTC. A copy in qcnv that is up to 600 s old can overstate the level by the GNSS time
//     used since (a power cycle inside that window); that error is bounded by 600 s of receiver time and accepted [Д].
// Units: the level is held in 1/86400 s ("ticks"): one powered second refills refillSecPerDay ticks, one GNSS millisecond costs 86.4 ticks.
#pragma once
#include "hal/nvs_backend.h"
#include <stdint.h>
namespace qcfw {

struct GnssBudgetRecord {
  uint32_t magic;
  int32_t levelTicks;         // <= capacity; may go NEGATIVE down to -debtSec: GNSS time that was used beyond the level is paid back before the bucket counts as non-empty again
  uint32_t lastRunSec;        // runSec of the last update
  uint32_t check;             // crc32 of everything above
  static constexpr uint32_t kMagic = 0x51474231u;   // "QGB1"
};

struct GnssBudgetParams {
  uint32_t refillSecPerDay = 9900;      // cow 2.75 h/day; sheep 10000 (provisional)
  uint32_t capacitySec = 1800;          // burst reserve
  uint32_t debtSec = 300;               // the most the level may go below zero (a paced session that began with less than its length left)
  uint32_t initialSec = 600;            // a missing / corrupt record: a third of the reserve [Д] (a new device is not given a full tank by accident)
  uint32_t reserveSec = 1200;           // review item 4: below this level GREEN sessions run slower than the refill so the burst reserve rebuilds; only a real approach spends it [Д]
  uint32_t resumeSec = 120;             // once empty the bucket counts as "has budget" again only above this level (no flapping at the zero line) [Д]
  uint32_t persistEverySec = 600;
};

class GnssBudget {
 public:
  static constexpr const char* kNs = "diag";
  static constexpr const char* kKey = "gb1";
  explicit GnssBudget(const GnssBudgetParams& p = GnssBudgetParams()) : p_(p) {}
  // rec lives in RTC_NOINIT: garbage (bad magic / CRC) falls back to the qcnv copy, then to initialSec.
  void attach(GnssBudgetRecord* rec, const GnssBudgetRecord* nvsCopy, uint32_t runSec);
  // One accounting step: refill for the powered seconds since the last call, charge gnssMs of receiver time. Wrap-safe in runSec.
  void tick(uint32_t runSec, uint32_t gnssMs);
  bool empty() const { return !rec_ || emptyLatched_; }   // hysteresis: empty at 0, "has budget" again from resumeSec
  bool belowReserve() const { return levelSec() < p_.reserveSec; }
  uint32_t levelSec() const { return rec_ && rec_->levelTicks > 0 ? (uint32_t)rec_->levelTicks / 86400u : 0; }
  uint32_t levelTicks() const { return rec_ && rec_->levelTicks > 0 ? (uint32_t)rec_->levelTicks : 0; }
  int32_t levelTicksSigned() const { return rec_ ? rec_->levelTicks : 0; }
  // Fraction of powered time the receiver may be on in steady state, in parts per million (the pace of an empty bucket).
  uint32_t paceMicro() const { return (uint32_t)((uint64_t)p_.refillSecPerDay * 1000000ull / 86400ull); }
  const GnssBudgetParams& params() const { return p_; }
  // true at most once per persistEverySec powered seconds, and only when the level changed since the last request.
  bool takePersistRequest(uint32_t runSec);
  const GnssBudgetRecord* record() const { return rec_; }
  static bool valid(const GnssBudgetRecord& r, uint32_t capacityTicks, uint32_t debtTicks = 300u * 86400u);
  static bool loadCopy(INvsBackend* be, GnssBudgetRecord* out);
  static bool saveCopy(INvsBackend* be, const GnssBudgetRecord& r);
 private:
  void seal();
  GnssBudgetParams p_; GnssBudgetRecord* rec_ = nullptr; bool dirty_ = false, haveLast_ = false, emptyLatched_ = true; uint8_t costRemTenth_ = 0; uint32_t lastPersistSec_ = 0;
  uint32_t capTicks() const { return p_.capacitySec * 86400u; }
};

}  // namespace qcfw
