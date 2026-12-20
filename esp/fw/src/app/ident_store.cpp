#include "ident_store.h"
#include "qc_common.h"
#include "qc_crc32.h"
namespace qcfw {
namespace {
constexpr uint8_t kMagic[4] = {'Q', 'C', 'I', 'D'};
constexpr uint8_t kVersion = 1;
bool allZero(const uint8_t* p, size_t n) { uint8_t a = 0; for (size_t i = 0; i < n; i++) a |= p[i]; return a == 0; }
void wipeBuf(uint8_t* p, size_t n) { volatile uint8_t* v = p; for (size_t i = 0; i < n; i++) v[i] = 0; }
}  // namespace

bool IdentityStore::valid(const Identity& id) {
  if (id.collarId == 0 || id.baseId == 0) return false;
  if (allZero(id.key, sizeof id.key)) return false;
  return id.profile == AnimalProfile::COW || id.profile == AnimalProfile::SHEEP;
}

size_t IdentityStore::encode(const Identity& id, uint8_t out[kBlobLen]) {
  memcpy(out, kMagic, 4);
  out[4] = kVersion; out[5] = (uint8_t)id.profile; out[6] = id.pinRevision; out[7] = 0;
  qc::putU32(out + 8, id.collarId);
  qc::putU32(out + 12, id.baseId);
  memcpy(out + 16, id.key, 16);
  qc::putU32(out + 32, qc::crc32(out, 32));
  return kBlobLen;
}

IdentLoad IdentityStore::decode(const uint8_t* b, size_t n, Identity* out) {
  out->wipe(); out->collarId = 0; out->baseId = 0;
  if (n != kBlobLen) return IdentLoad::CORRUPT;
  if (memcmp(b, kMagic, 4) != 0 || b[4] != kVersion || b[7] != 0) return IdentLoad::CORRUPT;
  if (qc::getU32(b + 32) != qc::crc32(b, 32)) return IdentLoad::CORRUPT;
  Identity t;
  t.profile = (AnimalProfile)b[5]; t.pinRevision = b[6];
  t.collarId = qc::getU32(b + 8); t.baseId = qc::getU32(b + 12);
  memcpy(t.key, b + 16, 16);
  if (!valid(t)) { t.wipe(); return IdentLoad::CORRUPT; }
  *out = t;
  t.wipe();
  return IdentLoad::OK;
}

IdentLoad IdentityStore::load(Identity* out) {
  if (!out) return IdentLoad::ERROR;
  out->wipe(); out->collarId = 0; out->baseId = 0;
  if (!isQcPartition(be_)) return IdentLoad::ERROR;
  uint8_t buf[kBlobLen + 1];
  size_t n = 0;
  const NvsResult r = be_->getBlob(kNamespace, kKey, buf, sizeof buf, &n);
  IdentLoad res;
  if (r == NvsResult::NOT_FOUND) res = IdentLoad::ABSENT;
  else if (r != NvsResult::OK || n > sizeof buf) res = IdentLoad::ERROR;
  else res = decode(buf, n, out);
  wipeBuf(buf, sizeof buf);
  return res;
}

bool IdentityStore::write(const Identity& id) {
  if (!isQcPartition(be_) || !valid(id)) return false;
  uint8_t blob[kBlobLen], back[kBlobLen + 1];
  encode(id, blob);
  bool ok = be_->setBlob(kNamespace, kKey, blob, kBlobLen) == NvsResult::OK;
  if (ok) {
    size_t n = 0;
    ok = be_->getBlob(kNamespace, kKey, back, sizeof back, &n) == NvsResult::OK && n == kBlobLen && memcmp(back, blob, kBlobLen) == 0;
  }
  wipeBuf(blob, sizeof blob); wipeBuf(back, sizeof back);
  return ok;
}

}  // namespace qcfw
