// Board drivers of the collar (ESP32-S3, Arduino core + ESP-IDF). COMPILED, NEVER RUN ON A BOARD. Every driver refuses to act on an unset pin.
#pragma once
#include "hal/actuators.h"
#include "hal/battery.h"
#include "hal/clock.h"
#include "hal/gnss.h"
#include "hal/lock.h"
#include "hal/sleep.h"
#include "hal/temperature.h"
#include "hal/timer.h"
#include "hal/watchdog.h"
#include "platform/esp32/radio_radiolib.h"
#include "app/boot_loop_guard.h"
#include "app/signal_exec.h"
#include "app/gnss_budget.h"
#include "app/radio_restart.h"
#include "app/track_policy.h"
namespace qcfw {

// IClock whose ms() includes light-sleep time (esp_timer keeps counting while the CPU sleeps).
class EspClock : public IClock { public: uint32_t ms() override; uint64_t us() override; };

class UartGnss : public IGnss {   // power switch = Vext_Ctrl [polarity ПРОВЕРИТЬ B3]; refuses with unset pins
 public:
  UartGnss(int8_t rx, int8_t tx, int8_t vext, bool vextActiveHigh) : rx_(rx), tx_(tx), vext_(vext), hi_(vextActiveHigh) {}
  void power(bool on) override; bool powered() override { return on_; }
  size_t read(uint8_t* buf, size_t cap) override; void flush() override;
 private:
  int8_t rx_, tx_, vext_; bool hi_, on_ = false;
};

// Sound (I2S amplifier) and vibration (MOSFET). With any needed pin unset start() returns false and no pin is touched.
class GpioActuators : public IActuators {
 public:
  GpioActuators(int8_t vibPin, int8_t ampEnable, bool allowed) : vib_(vibPin), amp_(ampEnable), allowed_(allowed) {}
  void safeState();                                     // first line of setup(): every set pin to OFF (LOW)
  bool start(ActuatorKind kind, uint16_t durationMs, uint16_t toneHz) override;
  void stopAll() override; bool anyActive() override;   // anyActive() also READS the output pins: a pin that is high counts as active whatever the flag says
 private:
  int8_t vib_, amp_; bool allowed_; volatile bool on_ = false; volatile uint32_t untilMs_ = 0;
};

class AdcBattery : public IBattery {   // divider enable = ADC_Ctrl [polarity ПРОВЕРИТЬ], 16 samples averaged
 public:
  // allowed == the pin table is verified (kPinsVerified). Until then NO pin is touched and the reading is "unknown" (0): signals off, never CUTOFF.
  AdcBattery(int8_t adcPin, int8_t ctrlPin, bool allowed) : adc_(adcPin), ctrl_(ctrlPin), allowed_(allowed) {}
  uint16_t millivolts() override; bool chargerPresent() override { return false; }
 private:
  int8_t adc_, ctrl_; bool allowed_;
};

class ChipTemperature : public ITemperature { public: float celsius() override; };

// FreeRTOS mutex for SignalExec (review B1): taken by appTask, guardTask and the esp_timer task; sections are a few GPIO / timer calls long.
// A task-context mutex (not a spinlock, not an ISR primitive): legal from the esp_timer task because that is a task. begin() before the tasks start.
class EspMutex : public ILock {
 public:
  void begin(); void lock() override; void unlock() override; bool lockFor(uint32_t ms) override;
 private:
  void* h_ = nullptr;
};

// esp_timer one-shot; the callback calls SignalExec::onTimer().
class EspOneShot : public IOneShotTimer {
 public:
  void bind(SignalExec* exec) { exec_ = exec; }
  bool arm(uint32_t ms) override; void cancel() override;
 private:
  SignalExec* exec_ = nullptr; void* h_ = nullptr;
  static void cb(void* self);
};

class EspSleep : public ISleep {
 public:
  explicit EspSleep(IActuators* act = nullptr) : act_(act) {}
  WakeCause lightSleep(uint32_t maxMs) override;        // timer + USER_SW; re-checks that no actuator pin is high
  void deepSleep(uint32_t ms) override;                 // CUTOFF only
 private:
  IActuators* act_;
};

class EspWatchdog : public IWatchdog { public: void feed(WdtTask task) override; };

// RTC_NOINIT records (survive panic / brownout / software reset; garbage after power-on, every record carries magic + CRC).
BootLoopRecord* rtcBootRecord(); ActuatorRtcFlag* rtcActuatorFlag(); GnssBudgetRecord* rtcBudgetRecord(); RadioRestartRecord* rtcRadioRestartRecord();
bool resetWasPowerOn(); bool resetWasCrash();           // brownout, panic, task / interrupt WDT

}  // namespace qcfw
