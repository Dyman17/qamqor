#include "nvs_store.h"
namespace qcfw {

bool NvsStore::keyFor(qc::StoreRecord id, char out[3]) {
  const uint8_t v = (uint8_t)id;
  if (v >= 1 && v <= 6) { out[0] = 'r'; out[1] = (char)('0' + v); out[2] = '\0'; return true; }
  // base replay records: StoreRecord 0x40 + slot (slot 0..15) -> key "p0".."pf" (qc::kReplayRecordBase)
  if (v >= 0x40 && v <= 0x4F) { const uint8_t s = (uint8_t)(v - 0x40); out[0] = 'p'; out[1] = (char)(s < 10 ? '0' + s : 'a' + (s - 10)); out[2] = '\0'; return true; }
  return false;
}

qc::StoreRead NvsStore::read(qc::StoreRecord id, uint8_t* buf, size_t cap, size_t* len) {
  char key[3];
  if (!isQcPartition(be_) || !buf || !len || !keyFor(id, key)) return qc::StoreRead::ERROR;
  size_t n = 0;
  const NvsResult r = be_->getBlob(ns_, key, buf, cap, &n);
  if (r == NvsResult::NOT_FOUND) return qc::StoreRead::NOT_FOUND;
  if (r != NvsResult::OK || n > cap) return qc::StoreRead::ERROR;
  *len = n;
  return qc::StoreRead::OK;
}

bool NvsStore::write(qc::StoreRecord id, const uint8_t* buf, size_t len) {
  char key[3];
  if (!isQcPartition(be_) || !keyFor(id, key) || (!buf && len != 0)) return false;
  return be_->setBlob(ns_, key, buf, len) == NvsResult::OK;
}

}  // namespace qcfw
