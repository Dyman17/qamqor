// Base firmware entry (Heltec WiFi LoRa 32 V3). Phase P0/P1: safe start, AES-CCM self-test, NVS partition check.
// No radio, Wi-Fi or HTTP code yet (P2/P4). With unverified pins the transmitter is never enabled.
#include <Arduino.h>
#include "app/selftest.h"
#include "boards/pins_heltec_v3.h"
#include "platform/esp32/aead_mbedtls.h"
#include "platform/esp32/esp_nvs_backend.h"

namespace pins = qcfw::pins::heltec_v3;

#ifdef QC_RELEASE
static_assert(pins::kPinsVerified,
              "base_release refuses to build: the Heltec WiFi LoRa 32 V3 pins (RST, BUSY, DIO1, Vext, OLED) are NOT verified by the owner "
              "(see src/boards/pins_heltec_v3.h). Verify them against the Heltec V3.2 schematic, record it, then set kPinsVerified = true.");
#endif

namespace {
qcfw::EspNvsBackend g_nvs;
qcfw::MbedtlsAead g_aead;
}

void setup() {
  Serial.begin(115200);
  Serial.println("qamqor base fw P1");
  if (!pins::kPinsVerified) Serial.println("PINS_UNVERIFIED: transmitter stays disabled");
  Serial.println(qcfw::aeadSelfTest(g_aead) ? "aead selftest OK" : "AEAD_SELFTEST_FAILED: radio off");
  Serial.println(g_nvs.begin() ? "nvs qcnv OK" : "NVS_FAIL: nothing is erased automatically");
}

void loop() { delay(1000); }
