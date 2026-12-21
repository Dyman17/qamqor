// Heltec Wireless Tracker V2 (ESP32-S3FN8): the COLLAR board.
// Source of every value: docs/research/hardware-v1/16-tracker-v2-schematic-verification.md (Heltec V2.3 pin map and
// schematic, row "Документация pin map задаёт ..."). Anything that file does not confirm is kPinUnset.
// kPinsVerified stays false until the owner has checked the pins on the real board (bench item B3, two independent checks)
// and recorded it in docs/research/hardware-v1/. While it is false the firmware never enables actuators or the transmitter,
// and the *_release environments refuse to build.
#pragma once
#include "pins_common.h"
namespace qcfw { namespace pins { namespace tracker_v2 {

constexpr bool kPinsVerified = false;

// ---- documented by the vendor pin map (file 16), not yet confirmed on a board ----
constexpr int8_t kUserSw = 0;       // USER_SW (also a strapping pin)
constexpr int8_t kVbatRead = 1;     // Vbat_Read (ADC)
constexpr int8_t kAdcCtrl = 2;      // ADC_Ctrl (polarity NOT confirmed)
constexpr int8_t kVextCtrl = 3;     // Vext_Ctrl (polarity NOT confirmed)
constexpr int8_t kPaCsd = 4;        // PA_CSD
constexpr int8_t kPaCtx = 5;        // PA_CTX
constexpr int8_t kVfemCtrl = 7;     // VFEM_Ctrl
constexpr int8_t kGnssRst = 35;     // GNSS_RST
constexpr int8_t kGnssPps = 36;     // PPS
// GPIO33/34 carry GNSS_TX/GNSS_RX but the direction must be checked against the schematic net names (file 16).
constexpr int8_t kGnssUartRx = kPinUnset;   // ESP32 RX  (candidate 33 or 34, NOT decided)
constexpr int8_t kGnssUartTx = kPinUnset;   // ESP32 TX  (candidate 34 or 33, NOT decided)

// ---- NOT confirmed anywhere (file 16: "ни один GPIO не резервируется как готовый") ----
constexpr int8_t kLoraNss = kPinUnset;
constexpr int8_t kLoraSck = kPinUnset;
constexpr int8_t kLoraMosi = kPinUnset;
constexpr int8_t kLoraMiso = kPinUnset;
constexpr int8_t kLoraRst = kPinUnset;
constexpr int8_t kLoraBusy = kPinUnset;
constexpr int8_t kLoraDio1 = kPinUnset;
constexpr int8_t kVibration = kPinUnset;    // actuator: output, must be LOW from the first millisecond
constexpr int8_t kAmpEnable = kPinUnset;    // actuator
constexpr int8_t kI2sBclk = kPinUnset;
constexpr int8_t kI2sLrclk = kPinUnset;
constexpr int8_t kI2sDin = kPinUnset;

// Pins that drive actuators or the transmitter path: set to their OFF level first thing in setup().
// (Only pins that are actually set are touched.)
}}}  // namespace qcfw::pins::tracker_v2

// The entry point (collar_main / base_main) reaches the selected board through this alias, so a new board is a new pins header that ends the same way plus a
// platformio.ini environment with -DQC_PINS_HEADER="boards/<file>.h"; nothing in src/app changes.
namespace qcfw { namespace pins { namespace board = tracker_v2; } }
