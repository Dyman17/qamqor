// Identity of one device (collar or base peer): ids, AES-128 key, animal profile. Portable.
//
// Stored as ONE checksummed blob (namespace "ident", key "id1"), so a power cut inside a write leaves the old identity or the
// new one and never a mix of a new key with an old id (the plan listed four separate keys; one blob is the atomic form of the
// same data). Written only by provisioning. The key is never logged or printed by this module (check-hal-purity.mjs forbids
// logging calls in this file) and write() reads the blob back and compares before reporting success.
#pragma once
#include "hal/nvs_backend.h"
#include <stddef.h>
#include <stdint.h>
namespace qcfw {

enum class AnimalProfile : uint8_t { COW = 1, SHEEP = 2 };

struct Identity {
  uint32_t collarId = 0;      // senderId of the collar (device code as a number); must be non-zero
  uint32_t baseId = 0;        // id of the base; must be non-zero
  uint8_t key[16] = {0};      // AES-128 key of the pair; an all-zero key is refused
  AnimalProfile profile = AnimalProfile::COW;
  uint8_t pinRevision = 0;    // revision of the pin table the unit was provisioned with (informational)
  void wipe() { volatile uint8_t* p = key; for (size_t i = 0; i < sizeof key; i++) p[i] = 0; }
};

enum class IdentLoad : uint8_t { OK, ABSENT, CORRUPT, ERROR };

class IdentityStore {
 public:
  static constexpr const char* kNamespace = "ident";
  static constexpr const char* kKey = "id1";
  static constexpr size_t kBlobLen = 36;
  explicit IdentityStore(INvsBackend* backend = nullptr) : be_(backend) {}

  // OK fills *out. ABSENT = never provisioned. CORRUPT = bad magic/version/CRC/length/values. ERROR = backend failure.
  // On anything but OK *out is left wiped (all zero).
  IdentLoad load(Identity* out);
  // true only after the blob was written AND read back equal. Invalid values are refused before anything is written.
  bool write(const Identity& id);
  static bool valid(const Identity& id);

  static size_t encode(const Identity& id, uint8_t out[kBlobLen]);
  static IdentLoad decode(const uint8_t* b, size_t n, Identity* out);

 private:
  INvsBackend* be_;
};

}  // namespace qcfw
