#include "collar_boot.h"
namespace qcfw {

BootStatus collarBoot(IKeyedAead& aead, INvsBackend* backend, qc::Store* store, qc::CollarLink* link, uint32_t nowMs,
                      const AeadKat* kats, size_t katCount) {
  aead.clearKey();
  if (!aeadSelfTest(aead, kats, katCount)) return BootStatus::SELFTEST_FAILED;
  Identity id;
  IdentityStore ids(backend);
  switch (ids.load(&id)) {
    case IdentLoad::OK: break;
    case IdentLoad::ABSENT: return BootStatus::IDENTITY_ABSENT;
    case IdentLoad::CORRUPT: return BootStatus::IDENTITY_CORRUPT;
    default: return BootStatus::IDENTITY_ERROR;
  }
  // Key first: if the cipher cannot take the key, fail BEFORE the boot counter is consumed.
  BootStatus st = BootStatus::OK;
  if (!aead.setKey(id.key)) st = BootStatus::KEY_FAILED;
  else if (!link || !link->init(store, id.collarId, id.baseId, nowMs) || !link->radioOk()) st = BootStatus::LINK_INIT_FAILED;
  id.wipe();
  if (st != BootStatus::OK) aead.clearKey();
  return st;
}

}  // namespace qcfw
