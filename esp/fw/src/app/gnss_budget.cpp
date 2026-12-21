#include "app/gnss_budget.h"
#include "qc_crc32.h"
#include <stddef.h>
#include <string.h>
namespace qcfw {

bool GnssBudget::valid(const GnssBudgetRecord& r, uint32_t capacityTicks, uint32_t debtTicks) {
  return r.magic == GnssBudgetRecord::kMagic && r.levelTicks <= (int32_t)capacityTicks && r.levelTicks >= -(int32_t)debtTicks && r.check == qc::crc32((const uint8_t*)&r, offsetof(GnssBudgetRecord, check));
}
void GnssBudget::seal() { rec_->magic = GnssBudgetRecord::kMagic; rec_->check = qc::crc32((const uint8_t*)rec_, offsetof(GnssBudgetRecord, check)); }

bool GnssBudget::loadCopy(INvsBackend* be, GnssBudgetRecord* out) {
  if (!isQcPartition(be) || !out) return false;
  uint8_t buf[sizeof(GnssBudgetRecord) + 1]; size_t n = 0;
  if (be->getBlob(kNs, kKey, buf, sizeof buf, &n) != NvsResult::OK || n != sizeof(GnssBudgetRecord)) return false;
  memcpy(out, buf, sizeof *out); return true;           // validity is judged by attach() against the capacity in use
}
bool GnssBudget::saveCopy(INvsBackend* be, const GnssBudgetRecord& r) {
  if (!isQcPartition(be)) return false;
  return be->setBlob(kNs, kKey, (const uint8_t*)&r, sizeof r) == NvsResult::OK;
}

void GnssBudget::attach(GnssBudgetRecord* rec, const GnssBudgetRecord* nvsCopy, uint32_t runSec) {
  rec_ = rec; dirty_ = false; haveLast_ = false;
  if (!rec_) return;
  const uint32_t cap = capTicks();
  if (!valid(*rec_, cap, p_.debtSec * 86400u)) {
    if (nvsCopy && valid(*nvsCopy, cap, p_.debtSec * 86400u)) *rec_ = *nvsCopy;
    else { memset(rec_, 0, sizeof *rec_); rec_->levelTicks = (int32_t)(p_.initialSec * 86400u); }
    // the counter of the previous run is meaningless after a power-on: the powered-seconds counter restarts from the saved value, so lastRunSec is re-based
    rec_->lastRunSec = runSec;
    seal(); dirty_ = true;
  }
  emptyLatched_ = rec_->levelTicks < (int32_t)(p_.resumeSec * 86400u);
  // a record from a previous boot of the same powered-seconds timeline: refill for the time since its last update
  tick(runSec, 0);
}

void GnssBudget::tick(uint32_t runSec, uint32_t gnssMs) {
  if (!rec_) return;
  const int64_t cap = capTicks(), floorTicks = -(int64_t)p_.debtSec * 86400;
  int64_t lvl = rec_->levelTicks;
  const uint32_t dRun = (uint32_t)(runSec - rec_->lastRunSec);
  const bool back = dRun >= 0x80000000u;                                                // the counter went backwards (a restored older copy): re-base, refill nothing
  if (!back && dRun > 0) lvl += (int64_t)dRun * p_.refillSecPerDay;
  if (lvl > cap) lvl = cap;
  const uint64_t tenths = (uint64_t)gnssMs * 864ull + costRemTenth_;               // 1 ms = 86.4 ticks: the remainder is carried, nothing is lost to rounding
  const int64_t cost = (int64_t)(tenths / 10ull); costRemTenth_ = (uint8_t)(tenths % 10ull);
  lvl -= cost; if (lvl < floorTicks) lvl = floorTicks;
  if (lvl <= 0) emptyLatched_ = true; else if (lvl >= (int64_t)p_.resumeSec * 86400) emptyLatched_ = false;
  if (!back && dRun == 0 && cost == 0) return;
  rec_->lastRunSec = runSec; rec_->levelTicks = (int32_t)lvl; seal();
  if (gnssMs > 0) dirty_ = true;                       // refill alone is re-derived from the powered-seconds counter; only consumption is worth a flash write
}

bool GnssBudget::takePersistRequest(uint32_t runSec) {
  if (!dirty_) return false;
  if (haveLast_ && (uint32_t)(runSec - lastPersistSec_) < p_.persistEverySec) return false;
  dirty_ = false; haveLast_ = true; lastPersistSec_ = runSec; return true;
}

}  // namespace qcfw
