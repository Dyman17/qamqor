#include "nvs_store.h"
namespace qcfw {

bool NvsStore::keyFor(qc::StoreRecord id, char out[3]) {
  const uint8_t v = (uint8_t)id;
  if (v < 1 || v > 6) return false;
  out[0] = 'r'; out[1] = (char)('0' + v); out[2] = '\0';
  return true;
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
