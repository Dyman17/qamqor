// INvsBackend over ESP-IDF NVS, in the dedicated partition "qcnv" (board only).
#pragma once
#include "hal/nvs_backend.h"
namespace qcfw {
class EspNvsBackend : public INvsBackend {
 public:
  // nvs_flash_init_partition("qcnv"). On ANY error returns false and does NOT erase or format anything (an erase would reset the
  // boot counter and allow AES-CCM nonce reuse). The caller keeps the radio off.
  bool begin();
  const char* partition() const override { return kQcPartition; }
  NvsResult getBlob(const char* ns, const char* key, uint8_t* buf, size_t cap, size_t* len) override;
  NvsResult setBlob(const char* ns, const char* key, const uint8_t* buf, size_t len) override;
 private:
  bool ready_ = false;
};
}  // namespace qcfw
