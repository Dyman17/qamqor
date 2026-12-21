// Restart policy for a RUNTIME radio failure (review B3). Portable. Header only.
//   * A radio that is intentionally absent (IRadio::available() == false: unverified pins, no front-end driver) is NOT a failure: the collar runs without
//     uplinks and never restarts for it (RadioMac::unavailable()).
//   * A radio that failed at run time (RadioMac::failed()): at most kMaxRestarts restarts in a row; a restart that is followed by kStableSec of running
//     clears the count. Past the limit the collar stays UP without a radio (GNSS, zone filter, signals keep working locally) instead of looping.
//   * The count lives in RTC_NOINIT (magic + CRC); it is cleared by a power-on. Nothing is written to flash by this policy.
#pragma once
#include "qc_crc32.h"
#include <stddef.h>
#include <stdint.h>
namespace qcfw {

struct RadioRestartRecord {
  uint32_t magic;
  uint32_t count;
  uint32_t lastRunSec;
  uint32_t check;
  static constexpr uint32_t kMagic = 0x51525331u;   // "QRS1"
};

struct RadioRestartPolicy {
  static constexpr uint32_t kMaxRestarts = 3, kStableSec = 3600;
  static bool valid(const RadioRestartRecord& r) { return r.magic == RadioRestartRecord::kMagic && r.count <= 1000 && r.check == qc::crc32((const uint8_t*)&r, offsetof(RadioRestartRecord, check)); }
  static void seal(RadioRestartRecord* r) { r->magic = RadioRestartRecord::kMagic; r->check = qc::crc32((const uint8_t*)r, offsetof(RadioRestartRecord, check)); }
  // At boot: a power-on starts clean; garbage is clean as well.
  static void onBoot(RadioRestartRecord* r, bool powerOn) { if (powerOn || !valid(*r)) { r->count = 0; r->lastRunSec = 0; seal(r); } }
  // The radio failed at run time. true = restart now (the count was incremented first), false = stay up without a radio.
  static bool onRadioFail(RadioRestartRecord* r, uint32_t runSec) {
    if (!valid(*r)) { r->count = 0; r->lastRunSec = runSec; }
    // runSec MUST be the cumulative run seconds across boots (BootLoopRecord::runSec), never the uptime of this boot. Time that goes backwards is never "stable"
    // (review: an unsigned subtraction used to underflow and clear the counter, so a boot that failed earlier than the previous one reset the limit).
    if (r->count > 0 && runSec >= r->lastRunSec && runSec - r->lastRunSec >= kStableSec) r->count = 0;   // it ran for an hour since the last restart
    if (runSec > r->lastRunSec || r->count == 0) r->lastRunSec = runSec;
    if (r->count >= kMaxRestarts) { seal(r); return false; }
    r->count++; seal(r); return true;
  }
};

}  // namespace qcfw
