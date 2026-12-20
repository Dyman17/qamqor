// Boot gate of the collar radio. Portable. Order (any failure leaves the radio OFF and the link un-initialised):
//   1. AES-CCM known-answer self-test   2. identity from NVS ("never silently re-created")   3. the AES key is installed in the cipher
//   (before the counter is touched)   4. CollarLink::init (boot counter persisted and read back).
// Nothing here erases or creates identity or counters: a missing identity or counter (for example the partition was erased by
// someone else) is reported, and the collar stays silent until provisioning.
#pragma once
#include "app/ident_store.h"
#include "app/nvs_store.h"
#include "app/selftest.h"
#include "qc_link.h"
namespace qcfw {

enum class BootStatus : uint8_t { OK, SELFTEST_FAILED, IDENTITY_ABSENT, IDENTITY_CORRUPT, IDENTITY_ERROR, LINK_INIT_FAILED, KEY_FAILED };

BootStatus collarBoot(IKeyedAead& aead, INvsBackend* backend, qc::Store* store, qc::CollarLink* link, uint32_t nowMs,
                      const AeadKat* kats = kBuiltinKats, size_t katCount = 2);

}  // namespace qcfw
