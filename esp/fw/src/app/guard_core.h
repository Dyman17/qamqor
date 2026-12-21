// Logic of guardTask (plan 2.5 / 2.6), portable so that it is tested on the PC with scripted tasks. Header only.
//   * every pass: SignalExec::guardCheck() (deadline + 150 ms, "nothing should run" -> pin LOW);
//   * liveness: appTask reports with beat(); more than kGuardLivenessMs without a beat while the guard is NOT paused: stopAll() (silence) every pass until it
//     reports again; the task watchdog is the restart path (the guard never restarts the system itself);
//   * the pause protocol around light sleep: appTask raises pauseRequest(); the guard confirms (paused() == true) only when no actuator is active, and
//     from then on does not judge liveness; when the request is withdrawn the guard clears paused, RESETS the liveness clock (the time asleep is not a hang)
//     and only then checks again. Single writer per field (volatile, 32-bit): appTask writes req_ / beat_, the guard writes paused_.
#pragma once
#include "app/signal_exec.h"
#include "hal/actuators.h"
#include <stdint.h>
namespace qcfw {

class GuardCore {
 public:
  static constexpr uint32_t kLivenessMs = 3000;
  static constexpr uint32_t kMaxPauseMs = 12000;     // the longest sleep chunk (10 s, budget.h) plus 2 s
  GuardCore(SignalExec* exec, IActuators* act) : exec_(exec), act_(act) {}
  // ---- appTask side
  void beat(uint32_t nowMs) { beat_ = nowMs; haveBeat_ = true; }
  void setPauseRequest(bool r) { req_ = r; }
  bool paused() const { return paused_; }
  // ---- guard side: one pass (every kGuardPeriodMs)
  void step(uint32_t nowMs) {
    if (exec_) exec_->guardCheck();
    if (req_) {
      if (!paused_ && !(act_ && act_->anyActive()) && !(exec_ && exec_->active())) { paused_ = true; pausedAtMs_ = nowMs; }
      // review item 8: a RAISED request is not a free pass. Liveness is suspended only while the guard has CONFIRMED the pause (the CPU is about to sleep or asleep),
      // and even then only for kMaxPauseMs: a request that stays raised without a sleep that ends is a hang like any other.
      if (!paused_) { judge(nowMs); return; }
      if ((uint32_t)(nowMs - pausedAtMs_) > kMaxPauseMs) { if (exec_) exec_->stopAll(); staleStops_++; stale_ = true; }
      return;
    }
    if (paused_) { paused_ = false; beat_ = nowMs; haveBeat_ = true; resumes_++; return; }   // woke up: the sleep is not a hang
    judge(nowMs);
  }
  bool appStale() const { return stale_; }
  uint32_t staleStops() const { return staleStops_; }
  uint32_t resumes() const { return resumes_; }
 private:
  SignalExec* exec_; IActuators* act_;
  volatile bool req_ = false, paused_ = false; volatile uint32_t beat_ = 0; volatile bool haveBeat_ = false;
  void judge(uint32_t nowMs) {
    if (haveBeat_ && (uint32_t)(nowMs - beat_) > kLivenessMs) { if (exec_) exec_->stopAll(); staleStops_++; stale_ = true; }
    else stale_ = false;
  }
  uint32_t pausedAtMs_ = 0;
  bool stale_ = false; uint32_t staleStops_ = 0, resumes_ = 0;
};

}  // namespace qcfw
