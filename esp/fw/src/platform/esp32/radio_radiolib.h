// IRadio over RadioLib 8.0.0 (SX1262), board only (D-DEP1, approved 2026-12-21). COMPILED, NEVER RUN ON A BOARD.
// Safety: init() refuses (returns false, the chip is never configured) when the board pins are not verified, when a pin is unset, when the
// requested power is above 14 dBm, or when the air parameters are not the protocol's. Sync word 0x12 and standard IQ are set EXPLICITLY.
// FEM (PA_CSD / PA_CTX / VFEM_CTRL) control is OUR code behind IFem: the Tracker V2 implementation does not exist until the pins and their
// polarity are verified (bench B3), so there is no transmitter in this build.
#pragma once
#include "hal/radio.h"
#include <stdint.h>
namespace qcfw {

class IFem {
 public:
  virtual ~IFem() {}
  virtual bool available() = 0;       // false: pins/polarity not verified, the transmit path does not exist
  virtual void rx() = 0;
  virtual void tx() = 0;
  virtual void off() = 0;
};

struct RadioPins { int8_t nss, sck, mosi, miso, rst, busy, dio1; bool verified; };

// Chip-level hardware choices that RadioLib would otherwise default silently (review item 9). ALL UNVERIFIED [ПРОВЕРИТЬ B3: schematic of the Wireless Tracker V2]:
// a wrong TCXO voltage gives init error -706/-707, a wrong RF-switch choice gives a transmitter that radiates into a closed switch. They only matter once the pins are verified.
struct RadioHw {
  enum class Tcxo : uint8_t { NONE, V1_6, V1_8 };
  Tcxo tcxo = Tcxo::V1_8;           // [ПРОВЕРИТЬ B3] Heltec SX1262 boards carry a 1.8 V TCXO on DIO3
  bool dio2RfSwitch = true;         // [ПРОВЕРИТЬ B3] DIO2 drives the antenna switch on Heltec boards; our FEM lines (PA_CSD / PA_CTX / VFEM) stay in our code (IFem)
  bool ldoOnly = false;             // DC-DC regulator [ПРОВЕРИТЬ B3]
};

class RadioLibRadio : public IRadio {
 public:
  RadioLibRadio(const RadioPins& pins, IFem* fem, const RadioHw& hw = RadioHw()) : pins_(pins), fem_(fem), hw_(hw) {}
  bool available() override { return pins_.verified && fem_ && fem_->available(); }   // false = no transmitter on purpose (not a fault)
  bool init(const RadioConfig& cfg) override;
  CadResult cad() override;
  bool transmit(const uint8_t* frame, size_t len, uint32_t timeoutMs) override;
  bool startRx(uint32_t preambleTimeoutMs) override;
  RxEvent pollRx(uint8_t* buf, size_t cap, RxInfo* info) override;
  int16_t instantRssiDbx10() override;
  bool reset() override;
  void sleep() override;
 private:
  bool ready() const;
  RadioPins pins_; IFem* fem_; RadioHw hw_; RadioConfig cfg_; bool inited_ = false, rxOn_ = false; uint32_t rxStartMs_ = 0, preambleMs_ = 0; bool preamble_ = false; uint32_t preambleSeenMs_ = 0;
};

}  // namespace qcfw
