// HAL: LoRa transceiver (SX1262). Portable. No driver is implemented in P0/P1 (RadioLib is not approved);
// the host fake is tests/fakes/sim_radio.h.
#pragma once
#include <stddef.h>
#include <stdint.h>
namespace qcfw {

// Hard transmit power ceiling of the product (14 dBm EIRP). The real EIRP behind the board's FEM is measured on the bench (B9);
// the configured value may be LOWER, never higher. Not configurable at run time.
constexpr int8_t kTxPowerMaxDbm = 14;
constexpr int8_t kTxPowerMinDbm = -9;   // lowest power the current radio chip (SX126x) accepts [ПРОВЕРИТЬ]; a different radio chip changes this line and the matching message below (see docs/plans/hardware-swap-checklist.md)
// Compile-time guard for every constant transmit power in the code: checkedTxPowerDbm<15>() does not compile (negative compile check:
// esp/fw/tests/check-tx-power.mjs). A power that comes from data (a config blob, NVS) is refused at run time by RadioMac::init().
template <int P>
constexpr int8_t checkedTxPowerDbm() {
  static_assert(P <= kTxPowerMaxDbm, "transmit power above kTxPowerMaxDbm (14 dBm) is not allowed");
  static_assert(P >= kTxPowerMinDbm, "transmit power below -9 dBm (SX1262 minimum, [ПРОВЕРИТЬ] against the datasheet)");
  return (int8_t)P;
}

// Radio parameters (docs/architecture/lora-protocol.md). One channel for the pilot, the list lives in the config (decision D2).
struct RadioConfig {
  static constexpr size_t kMaxChannels = 3;
  uint32_t channelHz[kMaxChannels] = {867100000u, 867300000u, 867500000u};
  uint8_t channelCount = 1;            // D2: only channelHz[0] is used in the pilot
  uint8_t spreadingFactor = 10;
  uint16_t bandwidthKhz = 125;
  uint8_t codingRate = 5;              // 4/5
  uint8_t preambleSymbols = 8;
  // Review item 9: 14 dBm is the ceiling of the CHIP setting, not the EIRP behind the front end (bench B9 measures it). Until B9 the default is 10 dBm
  // [ПРОВЕРИТЬ B9]: a conservative value that cannot exceed the product ceiling whatever the FEM gain is.
  int8_t txPowerDbm = checkedTxPowerDbm<10>();               // must be <= kTxPowerMaxDbm; init() refuses more
  bool crc = true;
  bool explicitHeader = true;
};

enum class CadResult : uint8_t { FREE, BUSY, ERROR };
enum class RxEvent : uint8_t { NONE, FRAME, PREAMBLE_TIMEOUT, CRC_ERROR, ERROR };
struct RxInfo { size_t len = 0; int16_t rssiDbx10 = 0; int16_t snrDbx4 = 0; };

class IRadio {
 public:
  virtual ~IRadio() {}
  // false = this build / board intentionally has no transmitter (pins or the front end are not verified). That is NOT a fault: no restart, no retry.
  virtual bool available() { return true; }
  virtual bool init(const RadioConfig& cfg) = 0;
  virtual CadResult cad() = 0;
  // Blocks until TxDone or the timeout.
  virtual bool transmit(const uint8_t* frame, size_t len, uint32_t timeoutMs) = 0;
  virtual bool startRx(uint32_t preambleTimeoutMs) = 0;
  virtual RxEvent pollRx(uint8_t* buf, size_t cap, RxInfo* info) = 0;
  virtual int16_t instantRssiDbx10() = 0;
  virtual bool reset() = 0;
  virtual void sleep() = 0;
};
}  // namespace qcfw
