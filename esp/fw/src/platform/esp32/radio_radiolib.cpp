#include "platform/esp32/radio_radiolib.h"
#include <Arduino.h>
#include <RadioLib.h>
#include <SPI.h>
#include "app/radio_mac.h"   // kCadMaxMs, kRxMaxFrameMs, kRxGuardMs: the proven bounds of budget.h
namespace qcfw {
namespace {
constexpr uint8_t kSyncWord = 0x12;               // RADIOLIB_LORA_SYNC_WORD_PRIVATE, verified in the RadioLib 8.0.0 source; protocol D2
volatile bool g_dio1 = false;
void IRAM_ATTR onDio1() { g_dio1 = true; }
SX1262* g_chip = nullptr;                          // created in init() only when everything is verified (no heap otherwise)
alignas(SX1262) uint8_t g_chipMem[sizeof(SX1262)];
alignas(Module) uint8_t g_modMem[sizeof(Module)];
}  // namespace

bool RadioLibRadio::ready() const { return inited_ && g_chip && fem_ && fem_->available(); }

bool RadioLibRadio::init(const RadioConfig& cfg) {
  inited_ = false; if (fem_) fem_->off();
  if (!pins_.verified || !fem_ || !fem_->available()) return false;                       // no transmitter without verified pins
  if (pins_.nss < 0 || pins_.rst < 0 || pins_.busy < 0 || pins_.dio1 < 0 || pins_.sck < 0 || pins_.mosi < 0 || pins_.miso < 0) return false;
  if (cfg.txPowerDbm > kTxPowerMaxDbm || cfg.txPowerDbm < kTxPowerMinDbm) return false;     // the 14 dBm cap holds HERE as well
  if (cfg.spreadingFactor != 10 || cfg.bandwidthKhz != 125 || cfg.codingRate != 5 || cfg.preambleSymbols != 8 || !cfg.crc || !cfg.explicitHeader) return false;
  if (cfg.channelCount < 1) return false;
  cfg_ = cfg;
  if (!g_chip) {
    SPI.begin(pins_.sck, pins_.miso, pins_.mosi, pins_.nss);
    Module* m = new (g_modMem) Module(pins_.nss, pins_.dio1, pins_.rst, pins_.busy, SPI);
    g_chip = new (g_chipMem) SX1262(m);
  }
  g_chip->tcxoVoltage = hw_.tcxo == RadioHw::Tcxo::NONE ? VoltageNone : hw_.tcxo == RadioHw::Tcxo::V1_6 ? Voltage1V6 : Voltage1V8;
  g_chip->useRegulatorLDO = hw_.ldoOnly;
  ConfigLoRa_t c;
  c.frequency = cfg.channelHz[0]; c.bandwidth = RADIOLIB_UNIT_KILO(cfg.bandwidthKhz); c.spreadingFactor = cfg.spreadingFactor;
  c.codingRate = cfg.codingRate; c.syncWord = kSyncWord; c.power = cfg.txPowerDbm; c.preambleLength = cfg.preambleSymbols;
  if (g_chip->begin(c) != RADIOLIB_ERR_NONE) return false;
  if (g_chip->setDio2AsRfSwitch(hw_.dio2RfSwitch) != RADIOLIB_ERR_NONE) return false;
  if (g_chip->invertIQ(false) != RADIOLIB_ERR_NONE) return false;                            // standard IQ, explicitly
  if (g_chip->setCRC(2) != RADIOLIB_ERR_NONE) return false;
  if (g_chip->explicitHeader() != RADIOLIB_ERR_NONE) return false;
  if (g_chip->setOutputPower(cfg.txPowerDbm) != RADIOLIB_ERR_NONE) return false;
  g_chip->setDio1Action(onDio1);
  inited_ = true; rxOn_ = false; fem_->off();
  return true;
}

// CAD is bounded (review item 9): RadioLib's blocking scanChannel() waits for the IRQ without a timeout, a stuck BUSY / DIO1 would hang the task. Here the scan is
// started and DIO1 is polled for at most kCadMaxMs; a timeout puts the chip in standby and reports ERROR (the MAC resets and retries once).
CadResult RadioLibRadio::cad() {
  if (!ready()) return CadResult::ERROR;
  g_dio1 = false; fem_->rx();
  if (g_chip->startChannelScan() != RADIOLIB_ERR_NONE) { fem_->off(); return CadResult::ERROR; }
  const uint32_t t0 = millis(); bool done = false;
  while ((uint32_t)(millis() - t0) < kCadMaxMs) { if (g_dio1) { done = true; break; } delay(1); }
  const int16_t r = done ? g_chip->getChannelScanResult() : RADIOLIB_ERR_RX_TIMEOUT;
  if (!done) g_chip->standby();
  fem_->off();
  if (r == RADIOLIB_CHANNEL_FREE) return CadResult::FREE;
  if (r == RADIOLIB_LORA_DETECTED) return CadResult::BUSY;
  return CadResult::ERROR;
}

bool RadioLibRadio::transmit(const uint8_t* frame, size_t len, uint32_t timeoutMs) {
  if (!ready() || !frame || len == 0 || len > 255) return false;
  g_dio1 = false; rxOn_ = false;
  fem_->tx();
  bool ok = g_chip->startTransmit(frame, len) == RADIOLIB_ERR_NONE;
  const uint32_t t0 = millis();
  while (ok && !g_dio1) { if ((uint32_t)(millis() - t0) > timeoutMs) { ok = false; break; } delay(1); }
  if (ok) ok = (g_chip->getIrqFlags() & RADIOLIB_SX126X_IRQ_TX_DONE) != 0;
  g_chip->finishTransmit();
  fem_->off();                                                                                  // the amplifier is never left on
  return ok;
}

bool RadioLibRadio::startRx(uint32_t preambleTimeoutMs) {
  if (!ready()) return false;
  const RadioLibIrqFlags_t flags = RADIOLIB_SX126X_IRQ_RX_DONE | RADIOLIB_SX126X_IRQ_CRC_ERR | RADIOLIB_SX126X_IRQ_HEADER_ERR | RADIOLIB_SX126X_IRQ_PREAMBLE_DETECTED | RADIOLIB_SX126X_IRQ_HEADER_VALID;
  g_dio1 = false; fem_->rx();
  if (g_chip->startReceive(RADIOLIB_SX126X_RX_TIMEOUT_INF, flags, flags, 0) != RADIOLIB_ERR_NONE) { fem_->off(); return false; }
  rxOn_ = true; rxStartMs_ = millis(); preambleMs_ = preambleTimeoutMs; preamble_ = false;
  return true;
}

RxEvent RadioLibRadio::pollRx(uint8_t* buf, size_t cap, RxInfo* info) {
  if (!ready() || !rxOn_) return RxEvent::ERROR;
  const uint32_t f = g_chip->getIrqFlags();
  if ((f & RADIOLIB_SX126X_IRQ_PREAMBLE_DETECTED) && !preamble_) { preamble_ = true; preambleSeenMs_ = millis(); }
  if (f & (RADIOLIB_SX126X_IRQ_CRC_ERR | RADIOLIB_SX126X_IRQ_HEADER_ERR)) { g_chip->clearIrqFlags(f); rxOn_ = false; fem_->off(); return RxEvent::CRC_ERROR; }
  if (f & RADIOLIB_SX126X_IRQ_RX_DONE) {
    const size_t n = g_chip->getPacketLength();
    if (n == 0 || n > cap || g_chip->readData(buf, n) != RADIOLIB_ERR_NONE) { rxOn_ = false; fem_->off(); return RxEvent::CRC_ERROR; }
    if (info) { info->len = n; info->rssiDbx10 = (int16_t)(g_chip->getRSSI() * 10.0f); info->snrDbx4 = (int16_t)(g_chip->getSNR() * 4.0f); }
    rxOn_ = false; fem_->off(); return RxEvent::FRAME;
  }
  // a lone PREAMBLE_DETECTED (noise) must not keep the window open: a frame of 255 B is over kRxMaxFrameMs after its preamble (review item 9)
  if (preamble_ && (uint32_t)(millis() - preambleSeenMs_) > kRxMaxFrameMs + kRxGuardMs) { g_chip->clearIrqFlags(f); rxOn_ = false; g_chip->standby(); fem_->off(); return RxEvent::CRC_ERROR; }
  if (!preamble_ && (uint32_t)(millis() - rxStartMs_) >= preambleMs_) { rxOn_ = false; g_chip->standby(); fem_->off(); return RxEvent::PREAMBLE_TIMEOUT; }
  return RxEvent::NONE;
}

int16_t RadioLibRadio::instantRssiDbx10() { return ready() ? (int16_t)(g_chip->getRSSI(false) * 10.0f) : (int16_t)0x7FFF; }

bool RadioLibRadio::reset() { if (fem_) fem_->off(); if (!pins_.verified) return false; if (g_chip) g_chip->reset(); return init(cfg_); }

void RadioLibRadio::sleep() { rxOn_ = false; if (g_chip && inited_) g_chip->sleep(); if (fem_) fem_->off(); }

}  // namespace qcfw
