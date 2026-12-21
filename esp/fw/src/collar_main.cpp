// Collar firmware entry (Heltec Wireless Tracker V2). P0/P1 boot gate + P3 application tasks (appTask, guardTask). COMPILED, NEVER RUN ON A BOARD.
// FACTS of this build: every driver refuses to act on an unverified / unset pin and the FEM implementation does not exist, so nothing can transmit, sound or vibrate. The pin table
// is unverified (kPinsVerified == false): every actuator pin is kPinUnset, so nothing is driven. kOutputsAllowed is the gate that future
// drivers must check before enabling any output; it is false until the owner has verified the pins.
#include "app/collar_boot.h"
#include "app/nvs_store.h"
#ifndef QC_PINS_HEADER
#define QC_PINS_HEADER "boards/pins_tracker_v2.h"   // the environment normally sets it (platformio.ini); this default is the Wireless Tracker V2
#endif
#include QC_PINS_HEADER
#include "platform/esp32/aead_mbedtls.h"
#include "platform/esp32/esp_nvs_backend.h"
#include "platform/esp32/collar_hw.h"
#include "app/collar_app.h"
#include "app/build_time.h"
#include "app/budget.h"
#include "app/guard_core.h"
#include "app/ident_store.h"
#include "app/radio_restart.h"
#include "hal/wait.h"
#include "hal/random.h"
#include <esp_random.h>
#include <new>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <esp_task_wdt.h>
#include <Arduino.h>   // LAST: it defines LOW / HIGH, which are enumerators in the core headers

namespace bp = qcfw::pins::board;

// Future actuator/transmitter drivers must not enable an output unless this is true.
constexpr bool kOutputsAllowed = bp::kPinsVerified;

#ifdef QC_RELEASE
static_assert(bp::kPinsVerified,
              "collar_release refuses to build: the Wireless Tracker V2 pins are NOT verified by the owner "
              "(see docs/research/hardware-v1/16-tracker-v2-schematic-verification.md, bench item B3). "
              "Verify them on the board, record it, then set kPinsVerified = true in src/boards/pins_tracker_v2.h.");
#endif

namespace {
using namespace qcfw;
EspNvsBackend g_nvs;
NvsStore g_store(&g_nvs);
MbedtlsAead g_aead;
qc::CollarLink g_link;                 // static: never on a task stack
qc::Governor g_gov; qc::TelemetryQueue g_queue; qc::AirtimeBudget g_budget;
BootStatus g_boot = BootStatus::SELFTEST_FAILED;
EspClock g_clock; UartGnss g_gnss(bp::kGnssUartRx, bp::kGnssUartTx, bp::kVextCtrl, true);
GpioActuators g_act(bp::kVibration, bp::kAmpEnable, kOutputsAllowed);
AdcBattery g_batt(bp::kVbatRead, bp::kAdcCtrl, kOutputsAllowed); ChipTemperature g_temp; EspOneShot g_timer; EspMutex g_actLock; EspSleep g_sleep(&g_act); EspWatchdog g_wdt;
struct NoFem : IFem { bool available() override { return false; } void rx() override {} void tx() override {} void off() override {} } g_fem;   // the real FEM driver waits for bench B3
RadioLibRadio g_radio(RadioPins{bp::kLoraNss, bp::kLoraSck, bp::kLoraMosi, bp::kLoraMiso, bp::kLoraRst, bp::kLoraBusy, bp::kLoraDio1, bp::kPinsVerified}, &g_fem);
GuardCore* g_gc = nullptr;
// Waits are cut into <= 1 s pieces and each piece is a heartbeat for the guard (liveness only). They do NOT feed the task watchdog: a hang inside a bounded
// wait must reach the WDT, the longest legal stretch is proven in budget.h (review B2).
struct EspWait : IWait {
  void waitMs(uint32_t ms) override {
    uint32_t left = ms ? ms : 1;
    while (left > 0) { const uint32_t c = left > 1000 ? 1000 : left; vTaskDelay(pdMS_TO_TICKS(c)); left -= c; if (g_gc) g_gc->beat(millis()); }
  }
} g_wait;
struct EspRandom : IRandom { uint32_t range(uint32_t lo, uint32_t hi) override { return lo + esp_random() % (hi - lo + 1u); } } g_rng;
LinkGate g_gate; BootLoopGuard g_guard;
CollarApp* g_app = nullptr; RadioMac* g_mac = nullptr;
GnssBudgetRecord g_budgetCopyMem; bool g_haveBudgetCopy = false;
// CUMULATIVE run seconds across boots (the boot-loop record), refreshed by CollarApp every step; a per-boot uptime would restart from zero and defeat the restart limit.
uint32_t runSec() { const BootLoopRecord* r = rtcBootRecord(); const uint32_t cum = r ? r->runSec : 0; const uint32_t up = (uint32_t)(g_clock.us() / 1000000u); return cum > up ? cum : up; }

void safePins() { g_act.safeState(); }
const char* name(BootStatus s) {
  switch (s) {
    case BootStatus::OK: return "OK";
    case BootStatus::SELFTEST_FAILED: return "SELFTEST_FAILED";
    case BootStatus::IDENTITY_ABSENT: return "IDENTITY_ABSENT";
    case BootStatus::IDENTITY_CORRUPT: return "IDENTITY_CORRUPT";
    case BootStatus::IDENTITY_ERROR: return "IDENTITY_ERROR";
    case BootStatus::LINK_INIT_FAILED: return "LINK_INIT_FAILED";
    default: return "KEY_FAILED";
  }
}

// guardTask: actuator deadline (+150 ms), liveness of appTask, pause protocol around light sleep (plan 2.5). It never starts an actuator. It is subscribed to the
// task watchdog and resets it every pass: a stuck guard is a reset (review item 5).
void guardTask(void*) {
  esp_task_wdt_add(nullptr);
  for (;;) {
    esp_task_wdt_reset();
    if (g_gc) g_gc->step(millis());
    vTaskDelay(pdMS_TO_TICKS(qcfw::kGuardPeriodMs));
  }
}

void radioFailureOnce() {
  static bool handled = false;
  if (handled || !g_mac->failed()) return;
  handled = true;
  g_act.stopAll();
  if (RadioRestartPolicy::onRadioFail(rtcRadioRestartRecord(), runSec())) { Serial.println("RADIO_FAIL: restart"); delay(50); esp_restart(); }
  Serial.println("RADIO_FAIL: restart limit reached, staying up without a radio");   // GNSS, zone filter and signals keep working locally
}

void appTask(void*) {
  esp_task_wdt_add(nullptr);
  for (;;) {
    esp_task_wdt_reset();
    g_gc->beat(millis());
    const uint32_t waitMs = g_app->step();                                         // <= kCollarMaxWakeMs, no clamp to 1 s any more
    radioFailureOnce();
    g_app->persistIfDue(&g_nvs);
    if (g_app->cutoffRequested()) {                                                // review item 6: GNSS + radio off, signals stopped, persisted, then deep sleep
      g_app->enterCutoff(); g_app->persistIfDue(&g_nvs); g_act.stopAll();
      g_sleep.deepSleep(3600u * 1000u);
    }
    const SleepInputs si = g_app->sleepInputs(g_clock.ms(), g_gc->paused());
    if (SleepGate::maySleep(si)) {
      esp_task_wdt_reset();
      g_sleep.lightSleep(waitMs > kMaxSleepChunkMs ? kMaxSleepChunkMs : waitMs);
      esp_task_wdt_reset();
      g_gc->setPauseRequest(false); g_gc->beat(millis());
    } else {
      g_gc->setPauseRequest(SleepGate::blocker(si) == SleepBlock::GUARD_NOT_PAUSED);
      vTaskDelay(pdMS_TO_TICKS(waitMs < 10 ? waitMs : 10));
    }
  }
}
}  // namespace

void setup() {
  safePins();   // first thing: actuators off
  setCpuFrequencyMhz(80);   // [ПРОВЕРИТЬ B1] 80 MHz is the plan 2.5 setting for the 0.35 mA estimate; UART/I2S/SPI clocks derive from the APB clock and must be re-checked on the bench
  esp_task_wdt_init(kTaskWdtMs / 1000u, true);   // plan 2.6 L1: 15 s, panic on timeout; the Arduino default is NOT relied on
  Serial.begin(115200);
  Serial.println("qamqor collar fw P3");
  if (!kOutputsAllowed) Serial.println("PINS_UNVERIFIED: actuators and transmitter stay disabled");
  if (!g_nvs.begin()) { Serial.println("NVS_FAIL: radio off (nothing is erased automatically)"); return; }
  g_boot = collarBoot(g_aead, &g_nvs, &g_store, &g_link, g_clock.ms());
  Serial.print("boot gate: "); Serial.println(name(g_boot));
  // boot-loop guard: RTC record + qcnv copy, then the actuator-on flag (rule 5)
  BootLoopRecord copy; const bool haveCopy = BootLoopGuard::loadCopy(&g_nvs, &copy);
  const bool powerOn = resetWasPowerOn();
  g_guard.onBoot(rtcBootRecord(), haveCopy ? &copy : nullptr, powerOn ? ResetKind::POWER_ON : resetWasCrash() ? ResetKind::CRASH : ResetKind::CLEAN);
  if (collarActuatorBootCheck(rtcActuatorFlag(), powerOn, &g_guard, rtcBootRecord())) Serial.println("DIAG: actuator was on at the last reset");
  if (g_guard.takePersistRequest()) BootLoopGuard::saveCopy(&g_nvs, *rtcBootRecord());
  RadioRestartPolicy::onBoot(rtcRadioRestartRecord(), powerOn);
  if (g_boot != BootStatus::OK) return;                                              // no identity, no link: telemetry and signals stay off
  if (!g_gov.init(&g_store, g_link.bootId(), g_clock.ms())) Serial.println("GOVERNOR_FAULT: signals denied");   // counter fault = deny
  g_queue.init(g_link.bootId()); g_budget.startAfterReboot(g_clock.ms());
  g_gate.link = &g_link;
  static MacDeps md; md.radio = &g_radio; md.clock = &g_clock; md.wait = &g_wait; md.rng = &g_rng; md.gate = &g_gate; md.budget = &g_budget;
  static CollarIo io; io.clock = &g_clock; io.gnss = &g_gnss; io.battery = &g_batt; io.temp = &g_temp; io.actuators = &g_act; io.timer = &g_timer; io.actLock = &g_actLock;
  io.link = &g_link; io.gov = &g_gov; io.queue = &g_queue; io.aead = &g_aead; io.bootGuard = &g_guard; io.bootRec = rtcBootRecord(); io.actFlag = rtcActuatorFlag(); io.budgetRec = rtcBudgetRecord();
  g_haveBudgetCopy = GnssBudget::loadCopy(&g_nvs, &g_budgetCopyMem); io.budgetCopy = g_haveBudgetCopy ? &g_budgetCopyMem : nullptr;
  static AppConfig cfg;
  { IdentityStore ids(&g_nvs); Identity id; if (ids.load(&id) == IdentLoad::OK) cfg.profile = id.profile == AnimalProfile::SHEEP ? Profile::SHEEP : Profile::COW; id.wipe(); }   // no species stored: the cow profile (the server's config blob does not carry it)
  cfg.actuatorsAvailable = kOutputsAllowed; cfg.buildUtcSec = kBuildUtcSec;
  alignas(RadioMac) static uint8_t macMem[sizeof(RadioMac)];     // the app is the MAC's observer and the MAC is the app's radio: built in this order
  io.mac = reinterpret_cast<RadioMac*>(macMem);
  static CollarApp app(io, cfg); g_app = &app; md.observer = &app;
  RadioMac& mac = *new (macMem) RadioMac(md); g_mac = &mac;
  g_actLock.begin(); g_timer.bind(&app.exec());
  static GuardCore gc(&app.exec(), &g_act); g_gc = &gc;
  if (!mac.init(RadioConfig())) Serial.println(mac.unavailable() ? "RADIO_OFF: intentionally unavailable (pins unverified), no transmission in this build" : "RADIO_FAIL at init");
  app.begin(g_clock.ms());
  xTaskCreatePinnedToCore(guardTask, "guard", 3072, nullptr, 5, nullptr, 0);
  xTaskCreatePinnedToCore(appTask, "app", 12288, nullptr, 3, nullptr, 1);
}

void loop() { delay(1000); }
