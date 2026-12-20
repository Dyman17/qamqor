// Collar firmware entry (Heltec Wireless Tracker V2). Phase P0/P1: pin safe state, AES-CCM self-test, NVS partition qcnv + identity, boot gate.
// FACTS of this build: there is no radio, actuator, GNSS or sleep driver in it, so nothing can transmit, sound or vibrate. The pin table
// is unverified (kPinsVerified == false): every actuator pin is kPinUnset, so nothing is driven. kOutputsAllowed is the gate that future
// drivers must check before enabling any output; it is false until the owner has verified the pins.
#include <Arduino.h>
#include "app/collar_boot.h"
#include "app/nvs_store.h"
#include "boards/pins_tracker_v2.h"
#include "platform/esp32/aead_mbedtls.h"
#include "platform/esp32/esp_nvs_backend.h"

namespace pins = qcfw::pins::tracker_v2;

// Future actuator/transmitter drivers must not enable an output unless this is true.
constexpr bool kOutputsAllowed = pins::kPinsVerified;

#ifdef QC_RELEASE
static_assert(pins::kPinsVerified,
              "collar_release refuses to build: the Wireless Tracker V2 pins are NOT verified by the owner "
              "(see docs/research/hardware-v1/16-tracker-v2-schematic-verification.md, bench item B3). "
              "Verify them on the board, record it, then set kPinsVerified = true in src/boards/pins_tracker_v2.h.");
#endif

namespace {
qcfw::EspNvsBackend g_nvs;
qcfw::NvsStore g_store(&g_nvs);
qcfw::MbedtlsAead g_aead;
qc::CollarLink g_link;                 // static: never on a task stack
qcfw::BootStatus g_boot = qcfw::BootStatus::SELFTEST_FAILED;

// Actuator pins to their OFF level (LOW = off is an ASSUMPTION [ПРОВЕРИТЬ polarity, bench B2]). Only pins that are set are touched; today
// none is set. The level is written BEFORE pinMode(OUTPUT) so the pin never glitches high, then written again.
// NOT touched, [ПРОВЕРИТЬ]: PA_CSD (GPIO4), PA_CTX (GPIO5), VFEM_CTRL (GPIO7). File 16 names these nets but does not confirm that they are
// outputs, their polarity or their power-up state, so no level is forced on them; the transmitter does not exist in this build.
void safePins() {
  const int8_t offPins[] = {pins::kVibration, pins::kAmpEnable};
  for (int8_t p : offPins) if (qcfw::pins::isSet(p)) { digitalWrite(p, LOW); pinMode(p, OUTPUT); digitalWrite(p, LOW); }
}
const char* name(qcfw::BootStatus s) {
  switch (s) {
    case qcfw::BootStatus::OK: return "OK";
    case qcfw::BootStatus::SELFTEST_FAILED: return "SELFTEST_FAILED";
    case qcfw::BootStatus::IDENTITY_ABSENT: return "IDENTITY_ABSENT";
    case qcfw::BootStatus::IDENTITY_CORRUPT: return "IDENTITY_CORRUPT";
    case qcfw::BootStatus::IDENTITY_ERROR: return "IDENTITY_ERROR";
    case qcfw::BootStatus::LINK_INIT_FAILED: return "LINK_INIT_FAILED";
    default: return "KEY_FAILED";
  }
}
}  // namespace

void setup() {
  safePins();   // first thing: actuators off
  Serial.begin(115200);
  Serial.println("qamqor collar fw P1");
  if (!kOutputsAllowed) Serial.println("PINS_UNVERIFIED: actuators and transmitter stay disabled");
  if (!g_nvs.begin()) {
    Serial.println("NVS_FAIL: radio off (nothing is erased automatically)");
    return;
  }
  g_boot = qcfw::collarBoot(g_aead, &g_nvs, &g_store, &g_link, millis());
  Serial.print("boot gate: "); Serial.println(name(g_boot));
}

void loop() { delay(1000); }
