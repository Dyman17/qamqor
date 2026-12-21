// Boot-loop guard (plan 2.6). Portable. Time base = cumulative RUN seconds persisted across resets (no wall clock, no RTC time needed):
//   5 crash resets within 1800 run-seconds                      -> SAFE
//   SAFE ends after 6 h (21600 run-s) without a crash           (a crash while SAFE restarts the 6 h)
//   3 SAFE entries within 24 h (86400 run-s)                    -> permanent SAFE until clearPermanent() (provisioning/service)
//   a run longer than 1800 s clears the pending crash list
// The record lives in RTC_NOINIT memory (survives soft/WDT/brownout resets, garbage after power-on) and a COPY in the qcnv partition
// (diag/bl1), written only on state changes, covers power-on resets. Deviation [Д]: run-seconds do not advance in deep sleep (CUTOFF), so
// "6 h" and "24 h" are lower bounds in wall time; RTC persistence of the board across brownout is not verified (bench B10/B23).
// SAFE means: the application sets GovInputs::safeFlag = true (signals denied; telemetry may continue). No onBoot yet = SAFE. Plan 2.6: when
// neither the RTC record nor the qcnv copy is readable the count starts from zero (no SAFE).
#pragma once
#include "hal/nvs_backend.h"
#include <stdint.h>
namespace qcfw {

struct BootLoopRecord {
  uint32_t magic;
  uint32_t runSec;             // cumulative run seconds at the last update
  uint32_t crashAt[5];         // runSec of the last crash resets, oldest first
  uint32_t entriesAt[3];       // runSec of the last SAFE entries, oldest first
  uint32_t safeSince;          // runSec when SAFE was entered / last extended
  uint16_t crashTotal;         // saturates at 999, never wraps
  uint8_t crashN, entriesN;
  uint8_t safeActive, permanent, reserved0, reserved1;
  uint32_t check;              // crc32 of everything above
};
enum class ResetKind : uint8_t { POWER_ON, CLEAN, CRASH };   // CRASH = panic, task/int WDT, brownout

class BootLoopGuard {
 public:
  static constexpr uint32_t kMagic = 0x51424C32u;            // "QBL2"
  static constexpr uint32_t kCrashLimit = 5, kCrashWindowSec = 1800, kSafeHoldSec = 6u * 3600u;
  static constexpr uint32_t kEntryLimit = 3, kEntryWindowSec = 86400u, kStableRunSec = 1800;
  static constexpr uint16_t kCrashTotalMax = 999;
  static constexpr const char* kNs = "diag";
  static constexpr const char* kKey = "bl1";

  // Call once at boot. rtc: the RTC_NOINIT record (read and rewritten); nvsCopy: the qcnv copy or nullptr if absent/unreadable.
  void onBoot(BootLoopRecord* rtc, const BootLoopRecord* nvsCopy, ResetKind kind);
  // Call periodically. Updates runSec, ends SAFE after 6 h, clears the crash list after a stable run.
  // uptimeMs is a 64-bit monotonic count since boot (review item 7: a 32-bit millisecond counter wraps after 49.7 days and the run seconds would jump back).
  void onUptime(BootLoopRecord* rtc, uint64_t uptimeMs);
  // true once after a state change (SAFE entered/left, permanent) that must be copied to qcnv with saveCopy().
  bool takePersistRequest() { const bool r = persist_; persist_ = false; return r; }
  // One more crash on top of the reset the guard already counted: an actuator was ON when the system reset (plan P3, rule 5). After onBoot().
  void noteExtraCrash(BootLoopRecord* rtc);
  void clearPermanent(BootLoopRecord* rtc);

  bool safe() const { return !booted_ || safeActive_ || permanent_; }
  bool permanent() const { return permanent_; }
  uint32_t crashTotal() const { return crashTotal_; }

  static bool valid(const BootLoopRecord& r);
  static void seal(BootLoopRecord* r);
  static bool loadCopy(INvsBackend* be, BootLoopRecord* out);   // false: absent, corrupt or I/O error
  static bool saveCopy(INvsBackend* be, const BootLoopRecord& r);
 private:
  void enterSafe(BootLoopRecord* r);
  void applyCrash(BootLoopRecord* r);
  void publish(BootLoopRecord* r);
  BootLoopRecord rec_;
  uint32_t bootRunSec_ = 0;
  bool booted_ = false, safeActive_ = true, permanent_ = false, persist_ = false;
  uint32_t crashTotal_ = 0;
};

}  // namespace qcfw
