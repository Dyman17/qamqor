#include "app/signal_exec.h"
#include "qc_crc32.h"
#include <stddef.h>
namespace qcfw {

void ActuatorRtcFlag::set(ActuatorRtcFlag* f, bool on) {
  if (!f) return;
  f->magic = kMagic; f->on = on ? 1u : 0u;
  f->check = qc::crc32((const uint8_t*)f, offsetof(ActuatorRtcFlag, check));
}
bool ActuatorRtcFlag::wasOn(const ActuatorRtcFlag& f) {
  if (f.magic != kMagic || f.check != qc::crc32((const uint8_t*)&f, offsetof(ActuatorRtcFlag, check))) return false;
  return f.on == 1u;
}

// Review item 7: the lock is taken with a timeout. A start that cannot take it does nothing (and writes the pins LOW); stop / guard paths that cannot take it
// still write the pins LOW (idempotent) so a stuck lock holder never keeps a motor alive.
bool SignalExec::start(ActuatorKind kind, uint16_t durationMs, uint16_t toneHz) {
  TimedLockGuard g(lock_, kLockWaitMs);
  if (!g.ok()) { act_->stopAll(); lockFailures_++; return false; }
  if (active_ || act_->anyActive()) return false;
  const uint16_t cap = kind == ActuatorKind::SOUND ? kSoundCapMs : kVibCapMs;
  if (durationMs == 0) return false;
  const uint16_t d = durationMs > cap ? cap : durationMs;
  ActuatorRtcFlag::set(flag_, true);                    // the flag first: a reset at any later point is noticed
  if (!timer_->arm(d)) { ActuatorRtcFlag::set(flag_, false); timerFailures_++; act_->stopAll(); return false; }   // no deadline timer, no actuator (the guard alone is not enough)
  deadlineMs_ = clk_->ms() + d;
  active_ = true;
  if (!act_->start(kind, d, toneHz)) { stopLocked(); return false; }
  starts_++;
  return true;
}

void SignalExec::stopLocked() {
  act_->stopAll();                                      // always, even when we think nothing runs
  timer_->cancel();
  if (active_) { lastStopMs_ = clk_->ms(); haveStopped_ = true; }
  active_ = false;
  ActuatorRtcFlag::set(flag_, false);
}

void SignalExec::stopAll() { TimedLockGuard g(lock_, kLockWaitMs); if (!g.ok()) { act_->stopAll(); lockFailures_++; return; } stopLocked(); }

void SignalExec::guardCheck() {
  TimedLockGuard g(lock_, kLockWaitMs);
  if (!g.ok()) { act_->stopAll(); lockFailures_++; return; }
  if (!active_) { act_->stopAll(); return; }            // review B1: whatever the flags say, the pin is driven to OFF (the driver's write is idempotent)
  if ((int32_t)(clk_->ms() - (deadlineMs_ + kGuardSlackMs)) >= 0) { deadlineStops_++; stopLocked(); return; }
  if (!act_->anyActive()) stopLocked();                 // the driver stopped by itself: close the books
}

}  // namespace qcfw
