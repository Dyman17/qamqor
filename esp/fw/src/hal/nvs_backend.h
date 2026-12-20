// HAL: raw non-volatile key/value blobs (ESP32 NVS on the board, FakeNvsBackend on the host). Portable.
//
// There is deliberately NO erase operation and no "format on error" in this interface: an NVS error must never be
// answered by wiping the partition (it would erase the boot counter and repeat AES-CCM nonces). If the backend cannot
// be opened, the radio stays off. The only erase in the whole firmware is the factory wipe of provisioning (later phase).
//
// PARTITION: the boot counter, identity and key live in the dedicated partition "qcnv", never in the default "nvs".
// Reason: arduino-esp32 initArduino() erases the DEFAULT nvs partition on NO_FREE_PAGES / NEW_VERSION_FOUND
// (cores/esp32/esp32-hal-misc.c), outside our code. NvsStore and IdentityStore refuse any backend whose partition() is not kQcPartition.
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <string.h>
namespace qcfw {
constexpr const char* kQcPartition = "qcnv";
enum class NvsResult : uint8_t { OK, NOT_FOUND, ERROR };
class INvsBackend {
 public:
  virtual ~INvsBackend() {}
  // Label of the flash partition this backend works in.
  virtual const char* partition() const = 0;
  // On OK: *len = blob size (<= cap). Buffer too small, any I/O or format problem: ERROR. Missing key: NOT_FOUND.
  virtual NvsResult getBlob(const char* ns, const char* key, uint8_t* buf, size_t cap, size_t* len) = 0;
  // Replaces the blob and commits it to flash. OK only when both succeeded.
  virtual NvsResult setBlob(const char* ns, const char* key, const uint8_t* buf, size_t len) = 0;
};
inline bool isQcPartition(const INvsBackend* b) { return b && b->partition() && strcmp(b->partition(), kQcPartition) == 0; }
}  // namespace qcfw
