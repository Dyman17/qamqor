#include "platform/esp32/collar_hw.h"
#include <Arduino.h>   // after the core headers: Arduino defines LOW / HIGH, which are enumerators in qc::BatteryLevel
#include <esp_sleep.h>
#include <esp_system.h>
#include <esp_timer.h>
#include <esp_task_wdt.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include "boards/pins_common.h"
namespace qcfw {

uint32_t EspClock::ms() { return (uint32_t)(esp_timer_get_time() / 1000); }
uint64_t EspClock::us() { return (uint64_t)esp_timer_get_time(); }

// ---- GNSS
void UartGnss::power(bool on) {
  if (!pins::isSet(vext_) || !pins::isSet(rx_) || !pins::isSet(tx_)) { on_ = false; return; }   // not verified: the receiver stays off
  if (on == on_) return;
  if (on) { pinMode(vext_, OUTPUT); digitalWrite(vext_, hi_ ? HIGH : LOW); Serial1.setRxBufferSize(1024); Serial1.begin(115200, SERIAL_8N1, rx_, tx_); }   // 1 KiB: a full second of NMEA at 115200 baud fits
  else { Serial1.end(); digitalWrite(vext_, hi_ ? LOW : HIGH); }
  on_ = on;
}
size_t UartGnss::read(uint8_t* buf, size_t cap) { if (!on_) return 0; size_t n = 0; while (n < cap && Serial1.available()) buf[n++] = (uint8_t)Serial1.read(); return n; }
void UartGnss::flush() { if (!on_) return; while (Serial1.available()) Serial1.read(); }

// ---- actuators
void GpioActuators::safeState() {
  const int8_t p[] = {vib_, amp_};
  for (int8_t x : p) if (pins::isSet(x)) { digitalWrite(x, LOW); pinMode(x, OUTPUT); digitalWrite(x, LOW); }
  on_ = false;
}
bool GpioActuators::start(ActuatorKind kind, uint16_t durationMs, uint16_t toneHz) {
  if (!allowed_ || on_ || durationMs == 0) return false;
  const uint16_t cap = kind == ActuatorKind::SOUND ? kSoundCapMs : kVibCapMs;     // the driver's own hard cap
  const uint16_t d = durationMs > cap ? cap : durationMs;
  untilMs_ = millis() + d;
  if (kind == ActuatorKind::VIBRATION) { if (!pins::isSet(vib_)) return false; on_ = true; digitalWrite(vib_, HIGH); return true; }     // the flag BEFORE the pin: a stop that lands in between still sees "on" and writes LOW
  if (!pins::isSet(amp_) || toneHz == 0) return false;      // sound needs the I2S pins (kI2s* are unset today): not implemented until verified
  return false;
}
void GpioActuators::stopAll() { if (pins::isSet(vib_)) digitalWrite(vib_, LOW); if (pins::isSet(amp_)) digitalWrite(amp_, LOW); on_ = false; }   // the flag is cleared only AFTER the pins are LOW
bool GpioActuators::anyActive() {
  if (on_ && (int32_t)(millis() - untilMs_) >= 0) stopAll();
  bool high = false;
  if (pins::isSet(vib_)) high = high || digitalRead(vib_) != LOW;             // the pin itself, not only our flag (review item 5)
  if (pins::isSet(amp_)) high = high || digitalRead(amp_) != LOW;
  return on_ || high;
}

// ---- battery / temperature
uint16_t AdcBattery::millivolts() {
  if (!allowed_ || !pins::isSet(adc_)) return 0;             // pins not verified (or unset): no pin is touched; 0 = "battery unknown" (signals off, never CUTOFF)
  if (pins::isSet(ctrl_)) { pinMode(ctrl_, OUTPUT); digitalWrite(ctrl_, HIGH); delay(2); }     // polarity ПРОВЕРИТЬ (B3)
  uint32_t acc = 0; for (int i = 0; i < 16; i++) acc += analogReadMilliVolts((uint8_t)adc_);
  if (pins::isSet(ctrl_)) digitalWrite(ctrl_, LOW);
  return (uint16_t)((acc / 16u) * 2u);                       // divider ratio ПРОВЕРИТЬ (B3): 2 is a placeholder
}
float ChipTemperature::celsius() { return temperatureRead(); }   // arduino-esp32 2.x: internal sensor, NaN on failure [ПРОВЕРИТЬ on the board]

// ---- mutex
void EspMutex::begin() { if (!h_) h_ = xSemaphoreCreateMutex(); }
void EspMutex::lock() { if (h_) xSemaphoreTake((SemaphoreHandle_t)h_, portMAX_DELAY); }
bool EspMutex::lockFor(uint32_t ms) { return h_ && xSemaphoreTake((SemaphoreHandle_t)h_, pdMS_TO_TICKS(ms)) == pdTRUE; }   // no created mutex = never taken = no actuator is ever allowed
void EspMutex::unlock() { if (h_) xSemaphoreGive((SemaphoreHandle_t)h_); }

// ---- timer / sleep / watchdog
void EspOneShot::cb(void* self) { EspOneShot* s = (EspOneShot*)self; if (s->exec_) s->exec_->onTimer(); }
bool EspOneShot::arm(uint32_t ms) {
  if (!h_) { esp_timer_create_args_t a = {}; a.callback = &EspOneShot::cb; a.arg = this; a.dispatch_method = ESP_TIMER_TASK; a.name = "act"; esp_timer_handle_t t = nullptr; if (esp_timer_create(&a, &t) != ESP_OK) return false; h_ = t; }
  esp_timer_stop((esp_timer_handle_t)h_);
  return esp_timer_start_once((esp_timer_handle_t)h_, (uint64_t)ms * 1000u) == ESP_OK;
}
void EspOneShot::cancel() { if (h_) esp_timer_stop((esp_timer_handle_t)h_); }

WakeCause EspSleep::lightSleep(uint32_t maxMs) {
  if (act_ && act_->anyActive()) { act_->stopAll(); return WakeCause::OTHER; }   // hal/sleep.h: the implementation re-checks that no actuator pin is high; if one is, silence and no sleep
  esp_sleep_enable_timer_wakeup((uint64_t)maxMs * 1000u);
  esp_light_sleep_start();
  switch (esp_sleep_get_wakeup_cause()) { case ESP_SLEEP_WAKEUP_TIMER: return WakeCause::TIMER; case ESP_SLEEP_WAKEUP_GPIO: return WakeCause::USER_SW; default: return WakeCause::OTHER; }
}
void EspSleep::deepSleep(uint32_t ms) { esp_sleep_enable_timer_wakeup((uint64_t)ms * 1000u); esp_deep_sleep_start(); }
void EspWatchdog::feed(WdtTask) { esp_task_wdt_reset(); }

// ---- RTC_NOINIT
RTC_NOINIT_ATTR static BootLoopRecord s_boot;
RTC_NOINIT_ATTR static ActuatorRtcFlag s_flag;
RTC_NOINIT_ATTR static GnssBudgetRecord s_budget;
RTC_NOINIT_ATTR static RadioRestartRecord s_radioRestart;
BootLoopRecord* rtcBootRecord() { return &s_boot; }
ActuatorRtcFlag* rtcActuatorFlag() { return &s_flag; }
GnssBudgetRecord* rtcBudgetRecord() { return &s_budget; }
RadioRestartRecord* rtcRadioRestartRecord() { return &s_radioRestart; }
bool resetWasPowerOn() { return esp_reset_reason() == ESP_RST_POWERON; }
bool resetWasCrash() { const esp_reset_reason_t r = esp_reset_reason(); return r == ESP_RST_PANIC || r == ESP_RST_INT_WDT || r == ESP_RST_TASK_WDT || r == ESP_RST_WDT || r == ESP_RST_BROWNOUT; }

}  // namespace qcfw
