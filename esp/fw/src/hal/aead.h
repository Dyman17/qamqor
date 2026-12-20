// HAL: AES-128-CCM with a settable key. Portable.
// qc::Aead (esp/core/qc_aead.h) has no key; the firmware needs one object per radio that is keyed before use
// (collar: its own key after the self-test; base: the key of the sender found by senderId).
// Implementations: platform/esp32/aead_mbedtls (board), tests/shim + the same adapter (host).
#pragma once
#include "qc_aead.h"
namespace qcfw {
class IKeyedAead : public qc::Aead {
 public:
  static constexpr size_t kKeyLen = 16;
  // false when the key cannot be installed. The key is copied; callers should wipe their copy.
  virtual bool setKey(const uint8_t key[kKeyLen]) = 0;
  // Wipes the stored key. After this seal/open return false until setKey().
  virtual void clearKey() = 0;
};
}  // namespace qcfw
