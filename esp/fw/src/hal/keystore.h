// HAL: lookup of the per-peer AES key (base side). Portable. The key never leaves the callee's buffer in a log.
#pragma once
#include <stdint.h>
namespace qcfw {
class IAesKeyStore {
 public:
  virtual ~IAesKeyStore() {}
  virtual bool loadKey(uint32_t peerId, uint8_t key[16]) = 0;
};
}  // namespace qcfw
