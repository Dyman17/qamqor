// Abstract persistent store (NVS / flash on hardware). Writes must be atomic replace.
// ANY store failure that affects counters/replay/config means: radio off (collar) or signals off (governor).
#pragma once
#include "qc_common.h"
namespace qc {

enum class StoreRecord : uint8_t {
  BOOT_COUNTER = 1, TX_STATE = 2, REPLAY_BASE = 3, CMD_STATE = 4, CONFIG_ACTIVE = 5, GOVERNOR = 6
};
enum class StoreRead : uint8_t { OK, NOT_FOUND, ERROR };

class Store {
 public:
  virtual ~Store() {}
  // On OK: *len = bytes written to buf (<= cap). Short buffer => ERROR.
  virtual StoreRead read(StoreRecord id, uint8_t* buf, size_t cap, size_t* len) = 0;
  virtual bool write(StoreRecord id, const uint8_t* buf, size_t len) = 0;
};

}  // namespace qc
