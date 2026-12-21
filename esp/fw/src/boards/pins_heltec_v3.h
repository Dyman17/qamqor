// Heltec WiFi LoRa 32 V3: the BASE board.
// SPI pins: the local Arduino variant (pins_arduino.h of heltec_wifi_lora_32_V3 in arduino-esp32 2.0.17: SS 8, SCK 9, MOSI 10,
// MISO 11) and docs/research/hardware-v1/03-electronics.md (radio on GPIO 8-14). RST/BUSY/DIO1, Vext/ADC and OLED pins must be
// checked against the Heltec V3.2 schematic (open item: the variant lists SDA/SCL 41/42, the repository says OLED 17/18/21).
// kPinsVerified stays false until the owner checks them; *_release environments refuse to build while it is false.
#pragma once
#include "pins_common.h"
namespace qcfw { namespace pins { namespace heltec_v3 {

constexpr bool kPinsVerified = false;

constexpr int8_t kLoraNss = 8;      // from the local Arduino variant (SS)
constexpr int8_t kLoraSck = 9;      // from the local Arduino variant
constexpr int8_t kLoraMosi = 10;    // from the local Arduino variant
constexpr int8_t kLoraMiso = 11;    // from the local Arduino variant
constexpr int8_t kLoraRst = kPinUnset;
constexpr int8_t kLoraBusy = kPinUnset;
constexpr int8_t kLoraDio1 = kPinUnset;
constexpr int8_t kVext = kPinUnset;
constexpr int8_t kOledSda = kPinUnset;
constexpr int8_t kOledScl = kPinUnset;
constexpr int8_t kOledRst = kPinUnset;

}}}  // namespace qcfw::pins::heltec_v3

// The entry point (collar_main / base_main) reaches the selected board through this alias, so a new board is a new pins header that ends the same way plus a
// platformio.ini environment with -DQC_PINS_HEADER="boards/<file>.h"; nothing in src/app changes.
namespace qcfw { namespace pins { namespace board = heltec_v3; } }
