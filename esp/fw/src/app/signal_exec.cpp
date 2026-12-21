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

bool SignalExec::start(ActuatorKind kind, uint16_t durationMs, uint16_t toneHz) {
  LockGuard g(lock_);
  if (active_ || act_->anyActive()) return false;
  const uint16_t cap = kind == ActuatorKind::SOUND ? kSoundCapMs : kVibCapMs;
  if (durationMs == 0) return false;
  const uint16_t d = durationMs > cap ? cap : durationMs;
  ActuatorRtcFlag::set(flag_, true);                    // the flag first: a reset at any later point is noticed
  timer_->arm(d);                                       // deadline first, actuator second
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

void SignalExec::stopAll() { LockGuard g(lock_); stopLocked(); }

void SignalExec::guardCheck() {
  LockGuard g(lock_);
  if (!active_) { act_->stopAll(); return; }            // review B1: whatever the flags say, the pin is driven to OFF (the driver's write is idempotent)
  if ((int32_t)(clk_->ms() - (deadlineMs_ + kGuardSlackMs)) >= 0) { deadlineStops_++; stopLocked(); return; }
  if (!act_->anyActive()) stopLocked();                 // the driver stopped by itself: close the books
}

}  // namespace qcfw
