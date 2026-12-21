// Actuator execution (plan P3 rule 3, 5). Portable. The ONLY path to IActuators in the collar application.
//   * start() refuses (false) while anything is active, caps the duration (sound 2000 ms, vibration 3000 ms) whatever the caller asked,
//     arms the hardware one-shot timer for the duration BEFORE the actuator is started, and records "an actuator is ON" in the RTC flag.
//   * stopAll() is idempotent and safe to call from the timer callback, the guard task (deadline + kGuardSlackMs) and the application.
//   * THREE contexts reach this class (appTask, guardTask, the esp_timer task). EVERY public method takes one ILock for its whole body
//     (review B1): the lock is a mutex on the board, legal from the esp_timer task (a task, not an ISR), nothing blocking runs inside it
//     (a GPIO write, esp_timer start / stop, a CRC). guardCheck() with !active_ ALWAYS calls act_->stopAll(): the flags never gate the pin.
//   * Fail-safe for the animal always means silence: any inconsistency ends in stopAll().
// RTC flag (rule 5): survives panic / brownout / software reset (RTC_NOINIT), garbage counts as "not set" (magic + CRC).
#pragma once
#include "hal/actuators.h"
#include "hal/clock.h"
#include "hal/lock.h"
#include "hal/timer.h"
#include <stdint.h>
namespace qcfw {

constexpr uint16_t kSoundCapMs = 2000, kVibCapMs = 3000;
constexpr uint32_t kGuardSlackMs = 150;
constexpr uint32_t kLockWaitMs = 50;     // bounded wait for the actuator lock (review item 7)

struct ActuatorRtcFlag {
  uint32_t magic, on, check;
  static constexpr uint32_t kMagic = 0x51415031u;   // "QAP1"
  static void set(ActuatorRtcFlag* f, bool on);
  static bool wasOn(const ActuatorRtcFlag& f);      // false for garbage
};

class SignalExec {
 public:
  SignalExec(IActuators* a, IOneShotTimer* t, IClock* c, ActuatorRtcFlag* flag, ILock* lock = nullptr) : act_(a), timer_(t), clk_(c), flag_(flag), lock_(lock) {}
  bool start(ActuatorKind kind, uint16_t durationMs, uint16_t toneHz);
  void stopAll();
  // timer callback (any context): same as stopAll().
  void onTimer() { stopAll(); }
  // guard task / application poll: stops everything when the deadline + kGuardSlackMs has passed or the actuator reports off.
  void guardCheck();
  bool active() const { return active_; }                 // a plain flag read: callers that act on it re-check inside start()
  uint32_t lastStopMs() const { return lastStopMs_; }
  bool haveStopped() const { return haveStopped_; }
  uint32_t starts() const { return starts_; }
  uint32_t deadlineStops() const { return deadlineStops_; }
  uint32_t lockFailures() const { return lockFailures_; }
  uint32_t timerFailures() const { return timerFailures_; }
 private:
  void stopLocked();
  IActuators* act_; IOneShotTimer* timer_; IClock* clk_; ActuatorRtcFlag* flag_; ILock* lock_;
  volatile bool active_ = false; bool haveStopped_ = false; uint32_t deadlineMs_ = 0, lastStopMs_ = 0, starts_ = 0, deadlineStops_ = 0, lockFailures_ = 0, timerFailures_ = 0;
};

}  // namespace qcfw
