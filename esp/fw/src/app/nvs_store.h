// qc::Store over INvsBackend. Portable (no ESP headers): runs on the board over EspNvsBackend and on the host over FakeNvsBackend.
//
// Layout (plan 3.6): namespace "qc", blob keys "r1".."r6" = the StoreRecord id (r2 is the reserved TX_STATE id, never written
// by the core). Every error is reported as an error, never repaired: there is no erase here and no retry that could hide a
// failed write. The core reads every critical write back and any failure switches the radio / the signals off.
#pragma once
#include "hal/nvs_backend.h"
#include "qc_store.h"
namespace qcfw {

class NvsStore : public qc::Store {
 public:
  static constexpr const char* kNamespace = "qc";
  explicit NvsStore(INvsBackend* backend = nullptr, const char* ns = kNamespace) : be_(backend), ns_(ns) {}
  void bind(INvsBackend* backend) { be_ = backend; }

  // NOT_FOUND only when the backend says so; a short buffer, an unknown record id, null arguments and every backend
  // error are ERROR.
  qc::StoreRead read(qc::StoreRecord id, uint8_t* buf, size_t cap, size_t* len) override;
  bool write(qc::StoreRecord id, const uint8_t* buf, size_t len) override;

  // "r<id>" for id 1..6; false (and out untouched) otherwise.
  static bool keyFor(qc::StoreRecord id, char out[3]);

 private:
  INvsBackend* be_;
  const char* ns_;
};

}  // namespace qcfw
