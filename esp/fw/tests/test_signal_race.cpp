// Review B1: SignalExec is reached by three contexts (appTask, guardTask, the esp_timer task). These tests inject the guard check and the timer
// callback at EVERY step inside start() and stopAll() (in the actuator driver, the timer and the flag writes) and check the PIN ITSELF, not the flags.
// The lock is modelled faithfully: a contender that arrives while the lock is held does not run until the holder releases it.
#include "harness.h"
#include "app/signal_exec.h"
#include <functional>
#include <vector>
using namespace qcfw;
namespace {

struct Hooks { int count = 0, injectAt = -1; std::function<void()> fire; void point() { if (count++ == injectAt && fire) fire(); } };

struct SimLock : ILock {
  int depth = 0; std::vector<std::function<void()>> pending; bool deferring = true;
  void lock() override { depth++; }
  void unlock() override { if (--depth == 0 && !pending.empty()) { auto p = pending; pending.clear(); for (auto& f : p) f(); } }
  // the contender arrives: runs now when the lock is free, otherwise as soon as the holder releases it (it would block meanwhile)
  void arrive(const std::function<void()>& f) { if (depth > 0 && deferring) pending.push_back(f); else f(); }
};

struct PinDriver : IActuators {   // the board driver's order: flag BEFORE the pin on start, flag cleared only AFTER the pin is low on stop
  Hooks* h; bool pinHigh = false, flagOn = false; int highs = 0;
  explicit PinDriver(Hooks* hk) : h(hk) {}
  bool start(ActuatorKind, uint16_t, uint16_t) override { flagOn = true; h->point(); pinHigh = true; highs++; h->point(); return true; }
  void stopAll() override { h->point(); pinHigh = false; h->point(); flagOn = false; }
  bool anyActive() override { return flagOn; }
};
struct Timer : IOneShotTimer {
  Hooks* h; bool armed = false; explicit Timer(Hooks* hk) : h(hk) {}
  bool arm(uint32_t) override { armed = true; h->point(); return true; }
  void cancel() override { armed = false; h->point(); }
};
struct Clk : IClock { uint32_t t = 1000; uint32_t ms() override { return t; } uint64_t us() override { return (uint64_t)t * 1000u; } };

struct Rig {
  Hooks h; SimLock lock; PinDriver drv; Timer tmr; Clk clk; ActuatorRtcFlag flag; SignalExec x;
  explicit Rig(bool useLock) : drv(&h), tmr(&h), x(&drv, &tmr, &clk, &flag, useLock ? static_cast<ILock*>(&lock) : nullptr) { ActuatorRtcFlag::set(&flag, false); }
  // the safety property over the physical pin: HIGH only while SignalExec believes it runs AND a deadline is armed
  bool ok() const { return !drv.pinHigh || (x.active() && tmr.armed); }
};

enum Who { GUARD = 1, TIMER = 2, BOTH = 3 };
void contender(Rig& r, int who, bool viaLock) {
  auto g = [&r]() { r.x.guardCheck(); };
  auto t = [&r]() { r.x.onTimer(); };
  auto run = [&](const std::function<void()>& f) { if (viaLock) r.lock.arrive(f); else f(); };
  if (who & GUARD) run(g);
  if (who & TIMER) run(t);
}

}  // namespace

TEST(signal_race_with_the_lock_no_injection_point_inside_start_or_stop_leaves_the_pin_high_without_a_deadline) {
  int checked = 0;
  for (int op = 0; op < 2; op++) {             // 0 = injection inside start(), 1 = injection inside stopAll() of a running actuator
    int n = 0;
    { Rig r(false); if (op != 0) r.x.start(ActuatorKind::VIBRATION, 3000, 0); r.h.count = 0; if (op == 0) r.x.start(ActuatorKind::VIBRATION, 3000, 0); else r.x.stopAll(); n = r.h.count; }
    CHECK(n >= 3);
    for (int k = 0; k < n; k++) for (int who = GUARD; who <= BOTH; who++) {
      Rig r(true);
      Rig* rp = &r;
      r.h.fire = [rp, who]() { contender(*rp, who, true); };
      if (op != 0) { r.x.start(ActuatorKind::VIBRATION, 3000, 0); }
      r.h.count = 0; r.h.injectAt = k;
      if (op == 0) { r.x.start(ActuatorKind::VIBRATION, 3000, 0); }
      else r.x.stopAll();
      CHECK(r.lock.depth == 0 && r.lock.pending.empty());
      CHECK(r.ok());
      checked++;
      // whatever interleaved: the system ends either fully on (active, armed, pin high) or fully off, and a later stop always silences the pin
      r.h.injectAt = -1; r.x.stopAll(); CHECK(!r.drv.pinHigh); CHECK(!r.tmr.armed); CHECK(!r.x.active()); CHECK(!ActuatorRtcFlag::wasOn(r.flag));
    }
  }
  CHECK(checked >= 18);
}

TEST(signal_race_the_same_interleavings_WITHOUT_a_lock_do_leave_the_pin_high_unarmed_so_the_test_has_teeth) {
  int violations = 0;
  int n = 0;
  { Rig r(false); r.x.start(ActuatorKind::VIBRATION, 3000, 0); n = r.h.count; }
  for (int k = 0; k < n; k++) for (int who = GUARD; who <= BOTH; who++) {
    Rig r(false); Rig* rp = &r;
    r.h.fire = [rp, who]() { contender(*rp, who, false); };
    r.h.count = 0; r.h.injectAt = k;
    r.x.start(ActuatorKind::VIBRATION, 3000, 0);
    if (!r.ok()) violations++;
  }
  CHECK(violations > 0);          // proves that the lock is what closes the hole, not a coincidence of the ordering
}

TEST(signal_race_guard_with_nothing_active_always_drives_the_pin_low_whatever_the_flags_say) {
  Hooks h; PinDriver d(&h); Timer t(&h); Clk c; ActuatorRtcFlag f; ActuatorRtcFlag::set(&f, false); SignalExec x(&d, &t, &c, &f);
  d.pinHigh = true; d.flagOn = false;                      // a pin HIGH with every flag saying off (the failure of the review)
  CHECK(!x.active()); CHECK(!d.anyActive());
  x.guardCheck(); CHECK(!d.pinHigh);
  d.pinHigh = true; x.guardCheck(); CHECK(!d.pinHigh);     // and again: no one-shot logic, every pass
}

// ---- review item 7: lock and timer failures keep the pin LOW
namespace {
struct FailLock : ILock { bool take = false; int unlocks = 0; void lock() override {} void unlock() override { unlocks++; } bool lockFor(uint32_t) override { return take; } };
struct FailTimer : IOneShotTimer { bool ok = true; bool armed = false; bool arm(uint32_t) override { if (ok) armed = true; return ok; } void cancel() override { armed = false; } };
struct Pin : IActuators { bool high = false; int lows = 0, highs = 0; bool start(ActuatorKind, uint16_t, uint16_t) override { high = true; highs++; return true; } void stopAll() override { high = false; lows++; } bool anyActive() override { return high; } };
}  // namespace

TEST(signal_timer_that_cannot_be_armed_means_the_actuator_is_never_started) {
  Pin pin; FailTimer tm; tm.ok = false; Clk clk; ActuatorRtcFlag flag; ActuatorRtcFlag::set(&flag, false);
  SignalExec x(&pin, &tm, &clk, &flag, nullptr);
  CHECK(!x.start(ActuatorKind::VIBRATION, 1000, 0)); CHECK(!x.start(ActuatorKind::SOUND, 500, 2700));
  CHECK_EQ(pin.highs, 0); CHECK(!pin.high); CHECK(!x.active()); CHECK(!ActuatorRtcFlag::wasOn(flag)); CHECK_EQ(x.timerFailures(), 2);
  tm.ok = true; CHECK(x.start(ActuatorKind::VIBRATION, 1000, 0)); CHECK(pin.high && tm.armed);       // and it works again once the timer does
}

TEST(signal_lock_that_cannot_be_taken_means_no_start_and_every_other_path_still_writes_the_pin_low) {
  Pin pin; FailTimer tm; Clk clk; ActuatorRtcFlag flag; ActuatorRtcFlag::set(&flag, false); FailLock lk;   // lk.take == false: a stuck holder or a mutex that was never created
  SignalExec x(&pin, &tm, &clk, &flag, &lk);
  CHECK(!x.start(ActuatorKind::VIBRATION, 1000, 0)); CHECK_EQ(pin.highs, 0); CHECK(pin.lows >= 1); CHECK_EQ(lk.unlocks, 0);   // never unlock a lock that was not taken
  pin.high = true;                                   // the pin is high for whatever reason while the lock is stuck
  x.guardCheck(); CHECK(!pin.high);
  pin.high = true; x.stopAll(); CHECK(!pin.high); pin.high = true; x.onTimer(); CHECK(!pin.high);
  CHECK(x.lockFailures() >= 4);
}
