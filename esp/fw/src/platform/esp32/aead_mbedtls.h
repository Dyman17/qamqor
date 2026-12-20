// AES-128-CCM (13-byte nonce, 8-byte MIC) over mbedTLS ccm.h (mbedTLS 2.28.x in the ESP32 Arduino core, hardware AES).
// Board code; the host build compiles this same file against tests/shim/mbedtls/ccm.h (a test-only software AES-CCM).
#pragma once
#include "hal/aead.h"
namespace qcfw {
class MbedtlsAead : public IKeyedAead {
 public:
  ~MbedtlsAead() override { clearKey(); }
  bool setKey(const uint8_t key[kKeyLen]) override;
  void clearKey() override;
  bool seal(const uint8_t nonce[qc::kNonceLen], const uint8_t* aad, size_t aadLen, const uint8_t* pt, size_t ptLen, uint8_t* ct,
            uint8_t tag[qc::kMicLen]) override;
  bool open(const uint8_t nonce[qc::kNonceLen], const uint8_t* aad, size_t aadLen, const uint8_t* ct, size_t ctLen,
            const uint8_t tag[qc::kMicLen], uint8_t* pt) override;
 private:
  uint8_t key_[kKeyLen] = {0};
  bool keySet_ = false;
};
}  // namespace qcfw
