// Base firmware entry (Heltec WiFi LoRa 32 V3 today; the board is selected by QC_PINS_HEADER). Safe start, AES-CCM self-test, NVS partition check; the P4 objects below are linked, not started.
// The base radio loop and the internet side are NOT wired in this entry. With unverified pins the transmitter is never enabled.
#include <Arduino.h>
#include "app/selftest.h"
#ifndef QC_PINS_HEADER
#define QC_PINS_HEADER "boards/pins_heltec_v3.h"   // the environment normally sets it (platformio.ini); this default is the Heltec WiFi LoRa 32 V3
#endif
#include QC_PINS_HEADER
#include "platform/esp32/aead_mbedtls.h"
#include "platform/esp32/esp_nvs_backend.h"
#include "platform/esp32/wifi_net.h"
#include "platform/esp32/http_client.h"
#include "platform/esp32/display_ssd1306.h"
#include "app/base_app.h"
#include "app/server_origin.h"
#include "app/build_time.h"

namespace pins = qcfw::pins::board;

#ifdef QC_RELEASE
static_assert(pins::kPinsVerified,
              "base_release refuses to build: the Heltec WiFi LoRa 32 V3 pins (RST, BUSY, DIO1, Vext, OLED) are NOT verified by the owner "
              "(see src/boards/pins_heltec_v3.h). Verify them against the Heltec V3.2 schematic, record it, then set kPinsVerified = true.");
#endif

namespace {
qcfw::EspNvsBackend g_nvs;
qcfw::MbedtlsAead g_aead;
// P4 objects: compiled and linked, NOT started. Starting them needs the owner decisions on Wi-Fi credential storage and the gateway key storage;
// nothing here connects to anything. The loop of the radio (P2/P3 base side) is not wired yet either.
qcfw::EspNet g_net;
qcfw::EspHttp g_http;
qcfw::EspDisplay g_display;
qcfw::BaseApp g_app;
}

void setup() {
  Serial.begin(115200);
  Serial.println("qamqor base fw P1");
  if (!pins::kPinsVerified) Serial.println("PINS_UNVERIFIED: transmitter stays disabled");
  Serial.println(qcfw::aeadSelfTest(g_aead) ? "aead selftest OK" : "AEAD_SELFTEST_FAILED: radio off");
  Serial.println(g_nvs.begin() ? "nvs qcnv OK" : "NVS_FAIL: nothing is erased automatically");
}

void loop() {
  // wiring (later): cfg.buildUtcSec = qcfw::kBuildUtcSec; g_net.setBuildUtcSec(cfg.buildUtcSec); g_app.begin(&radio, &g_http, &g_net, cfg, &lock); radio loop -> g_app.onUplink(...); g_app.pump(now) every ~250 ms.
  (void)g_net; (void)g_http; (void)g_display; (void)g_app;
  delay(1000);
}
