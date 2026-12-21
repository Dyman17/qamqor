#include "boot_loop_guard.h"
#include "qc_crc32.h"
#include <stddef.h>
#include <string.h>
namespace qcfw {

bool BootLoopGuard::valid(const BootLoopRecord& r) {
  return r.magic == kMagic && r.crashN <= 5 && r.entriesN <= 3 && r.crashTotal <= kCrashTotalMax && r.check == qc::crc32((const uint8_t*)&r, offsetof(BootLoopRecord, check));
}
void BootLoopGuard::seal(BootLoopRecord* r) { r->magic = kMagic; r->check = qc::crc32((const uint8_t*)r, offsetof(BootLoopRecord, check)); }

bool BootLoopGuard::loadCopy(INvsBackend* be, BootLoopRecord* out) {
  if (!isQcPartition(be) || !out) return false;
  uint8_t buf[sizeof(BootLoopRecord) + 1]; size_t n = 0;
  if (be->getBlob(kNs, kKey, buf, sizeof buf, &n) != NvsResult::OK || n != sizeof(BootLoopRecord)) return false;
  BootLoopRecord r; memcpy(&r, buf, sizeof r);
  if (!valid(r)) return false;
  *out = r; return true;
}
bool BootLoopGuard::saveCopy(INvsBackend* be, const BootLoopRecord& r) {
  if (!isQcPartition(be)) return false;
  return be->setBlob(kNs, kKey, (const uint8_t*)&r, sizeof r) == NvsResult::OK;
}

void BootLoopGuard::enterSafe(BootLoopRecord* r) {
  if (r->entriesN == 3) { r->entriesAt[0] = r->entriesAt[1]; r->entriesAt[1] = r->entriesAt[2]; r->entriesN = 2; }
  r->entriesAt[r->entriesN++] = r->runSec;
  r->safeActive = 1; r->safeSince = r->runSec; r->crashN = 0;
  if (r->entriesN == 3 && r->runSec - r->entriesAt[0] <= kEntryWindowSec) r->permanent = 1;
  persist_ = true;
}

void BootLoopGuard::publish(BootLoopRecord* r) {
  seal(r); rec_ = *r;
  safeActive_ = r->safeActive != 0; permanent_ = r->permanent != 0; crashTotal_ = r->crashTotal;
}

void BootLoopGuard::onBoot(BootLoopRecord* rtc, const BootLoopRecord* nvsCopy, ResetKind kind) {
  booted_ = true;
  if (!rtc) { safeActive_ = true; return; }
  const bool rtcOk = valid(*rtc), nvsOk = nvsCopy && valid(*nvsCopy);
  BootLoopRecord r; memset(&r, 0, sizeof r);
  if (kind == ResetKind::POWER_ON) { if (nvsOk) r = *nvsCopy; r.crashN = 0; }      // RTC memory is garbage after power-on
  else if (rtcOk) r = *rtc;
  else if (nvsOk) r = *nvsCopy;
  const bool wasSafe = r.safeActive != 0, wasPerm = r.permanent != 0;
  if (kind == ResetKind::CRASH) applyCrash(&r);
  bootRunSec_ = r.runSec;
  if (r.safeActive != wasSafe || r.permanent != wasPerm) persist_ = true;
  publish(&r);
  if (rtc != &rec_) *rtc = rec_;
}

void BootLoopGuard::applyCrash(BootLoopRecord* rp) {
  BootLoopRecord& r = *rp;
  if (r.crashTotal < kCrashTotalMax) r.crashTotal++;                             // saturates, never wraps
  if (r.crashN == 5) { for (int i = 0; i < 4; i++) r.crashAt[i] = r.crashAt[i + 1]; r.crashN = 4; }
  r.crashAt[r.crashN++] = r.runSec;
  // history unreadable (RTC garbage and no qcnv copy): count from zero, no SAFE (plan 2.6); this crash is the first one of the list
  if (r.safeActive) r.safeSince = r.runSec;                                  // a crash while SAFE restarts the 6 h
  else if (r.crashN == 5 && r.runSec - r.crashAt[0] <= kCrashWindowSec) enterSafe(&r);
}

void BootLoopGuard::noteExtraCrash(BootLoopRecord* rtc) {
  if (!rtc || !booted_) return;
  BootLoopRecord r = rec_;
  const bool wasSafe = r.safeActive != 0;
  applyCrash(&r);
  if ((r.safeActive != 0) != wasSafe) persist_ = true;
  publish(&r);
  *rtc = rec_;
}

void BootLoopGuard::onUptime(BootLoopRecord* rtc, uint64_t uptimeMs) {
  if (!rtc || !booted_) return;
  BootLoopRecord r = rec_;
  const uint64_t up = uptimeMs / 1000u;
  r.runSec = bootRunSec_ + (uint32_t)(up > 0xFFFFFFFFull ? 0xFFFFFFFFull : up);
  if (up >= kStableRunSec) r.crashN = 0;
  if (r.safeActive && !r.permanent && r.runSec - r.safeSince >= kSafeHoldSec) { r.safeActive = 0; r.crashN = 0; persist_ = true; }
  publish(&r);
  *rtc = rec_;
}

void BootLoopGuard::clearPermanent(BootLoopRecord* rtc) {
  if (!booted_) return;
  BootLoopRecord r = rec_;
  r.permanent = 0; r.safeActive = 0; r.entriesN = 0; r.crashN = 0; persist_ = true;
  publish(&r);
  if (rtc) *rtc = rec_;
}

}  // namespace qcfw
