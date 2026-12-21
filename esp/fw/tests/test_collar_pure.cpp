// P3 pure modules (host-tested only): track_policy, track day counter, temp_policy, signal_exec, gnss_watch, actuator RTC flag, D5 flags.
#include "test_util.h"
#include "app/track_policy.h"
#include "app/temp_policy.h"
#include "app/signal_exec.h"
#include "app/gnss_watch.h"
#include "app/gnss_budget.h"
#include "qc_crc32.h"
#include <stddef.h>
#include "app/boot_loop_guard.h"
#include "app/collar_app.h"
#include "qc_lora.h"
#include <math.h>
using namespace qcfw;

namespace {
PolicyIn in(float d, Profile p = Profile::COW) {
  PolicyIn x; x.fenceUsable = true; x.signalsInhibited = false; x.distKnown = true; x.inwardM = d; x.battery = BatteryState::OK; x.profile = p; return x;
}
struct FakeAct : IActuators {
  bool on = false, okStart = true; int starts = 0, stops = 0; ActuatorKind kind = ActuatorKind::SOUND; uint16_t lastDur = 0;
  bool start(ActuatorKind k, uint16_t d, uint16_t) override { if (!okStart) return false; on = true; kind = k; lastDur = d; starts++; return true; }
  void stopAll() override { on = false; stops++; }
  bool anyActive() override { return on; }
};
struct FakeTimer : IOneShotTimer { bool armed = false; uint32_t ms = 0; int arms = 0, cancels = 0; bool arm(uint32_t m) override { armed = true; ms = m; arms++; return true; } void cancel() override { armed = false; cancels++; } };
struct FakeClock : IClock { uint32_t t = 1000; uint32_t ms() override { return t; } uint64_t us() override { return (uint64_t)t * 1000u; } };
}  // namespace

TEST(track_policy_table_bands_and_period_formula) {
  TrackPolicy p;
  PolicyOut o = p.decide(in(700)); CHECK(o.mode == TrackMode::DEEP); CHECK_EQ(o.periodMs, 600000); CHECK_EQ(o.epochs, 1); CHECK(o.sysState == qc::SysState::EVAL);
  o = p.decide(in(400, Profile::SHEEP)); CHECK(o.mode == TrackMode::DEEP); CHECK_EQ(o.periodMs, 300000);
  o = p.decide(in(161)); CHECK(o.mode == TrackMode::DEEP);
  o = p.decide(in(160)); CHECK(o.mode == TrackMode::APPROACH); CHECK_EQ(o.periodMs, 120000); CHECK_EQ(o.epochs, 3); CHECK(o.sysState == qc::SysState::EVAL);
  o = p.decide(in(100)); CHECK(o.mode == TrackMode::APPROACH); CHECK_EQ(o.periodMs, 60000);
  o = p.decide(in(61)); CHECK(o.mode == TrackMode::APPROACH); CHECK_EQ(o.periodMs, 21000);
  o = p.decide(in(60)); CHECK(o.mode == TrackMode::APPROACH); CHECK_EQ(o.periodMs, 20000);     // D15 budget revision: 60 m is no longer TRACK
  o = p.decide(in(31)); CHECK(o.mode == TrackMode::APPROACH); CHECK_EQ(o.periodMs, 20000);      // the 20 s floor
  o = p.decide(in(30)); CHECK(o.mode == TrackMode::TRACK); CHECK(o.continuous); CHECK(o.sysState == qc::SysState::TRACK);   // continuous TRACK from 30 m
  { TrackParams tp; tp.minPeriodMs = 30000; TrackPolicy r(tp); o = r.decide(in(61)); CHECK_EQ(o.periodMs, 30000); }    // the floor is a parameter
}

TEST(track_policy_exit_needs_three_epochs_at_40m_and_does_not_chatter) {
  TrackPolicy p; PolicyOut o = p.decide(in(25)); CHECK(o.mode == TrackMode::TRACK);
  for (float d : {35.f, 39.9f, 31.f, 30.5f}) { o = p.decide(in(d)); CHECK(o.mode == TrackMode::TRACK); }        // 30..40 m: stays (hysteresis)
  o = p.decide(in(45)); CHECK(o.mode == TrackMode::TRACK); o = p.decide(in(50)); CHECK(o.mode == TrackMode::TRACK);
  o = p.decide(in(35)); CHECK(o.mode == TrackMode::TRACK);                                                       // the run was broken: starts again
  o = p.decide(in(41)); o = p.decide(in(42)); CHECK(o.mode == TrackMode::TRACK); o = p.decide(in(43)); CHECK(o.mode == TrackMode::APPROACH);
  CHECK(!p.latched());
  // a non-GREEN confirmed zone is TRACK at any distance and also resets the exit run
  PolicyIn z = in(100); z.zoneNotGreen = true; o = p.decide(z); CHECK(o.mode == TrackMode::TRACK);
  o = p.decide(in(100)); o = p.decide(in(100)); CHECK(o.mode == TrackMode::TRACK); o = p.decide(in(100)); CHECK(o.mode == TrackMode::APPROACH);
}

TEST(track_policy_empty_budget_paces_sessions_by_the_measured_session_length_and_the_refill_fraction) {
  const uint32_t cowPpm = 114583, sheepPpm = 187500;
  TrackPolicy p; PolicyIn x = in(20); x.budgetEmpty = true; x.paceMicro = cowPpm;                     // wants TRACK, the budget is empty
  PolicyOut o = p.decide(x); CHECK(o.mode == TrackMode::EXHAUSTED); CHECK(!o.continuous); CHECK(o.protectionWeak); CHECK_EQ(o.epochs, 3); CHECK(o.sysState == qc::SysState::EVAL);
  CHECK(o.periodMs >= 196000 && o.periodMs <= 197000);                                                // 22.5 s / 0.114583 = 196.4 s: "about 200 s"
  x.sessionMs = 30000; o = p.decide(x); CHECK(o.periodMs >= 261000 && o.periodMs <= 262500);          // derived from the MEASURED length, not hard-coded
  x.sessionMs = 0; x.paceMicro = sheepPpm; o = p.decide(x); CHECK_EQ(o.periodMs, 120000);            // sheep: "about 120 s"
  x.sessionMs = 1000; o = p.decide(x); CHECK_EQ(o.periodMs, 20000);                                   // floored
  x.sessionMs = 600000; o = p.decide(x); CHECK_EQ(o.periodMs, 600000);                                // and capped
  // a zone that is not GREEN does not buy continuous time when the budget is empty
  x = in(100); x.zoneNotGreen = true; x.budgetEmpty = true; x.paceMicro = cowPpm; o = p.decide(x); CHECK(o.mode == TrackMode::EXHAUSTED);
  // beyond 160 m the nominal period (600 s cow / 300 s sheep) is already slower than the pace: nothing changes, not weak
  p.reset(); x = in(300); x.budgetEmpty = true; x.paceMicro = cowPpm; o = p.decide(x); CHECK(o.mode == TrackMode::DEEP); CHECK(!o.protectionWeak); CHECK_EQ(o.periodMs, 600000);
  p.reset(); x = in(300, Profile::SHEEP); x.budgetEmpty = true; x.paceMicro = sheepPpm; o = p.decide(x); CHECK(o.mode == TrackMode::DEEP); CHECK_EQ(o.periodMs, 300000);
  // a nominal period slower than the pace is kept as it is (APPROACH never gets faster, only slower, when the budget is empty)
  p.reset(); x = in(150); x.budgetEmpty = true; x.paceMicro = sheepPpm; o = p.decide(x); CHECK(o.mode == TrackMode::EXHAUSTED); CHECK_EQ(o.periodMs, 120000);   // nominal 110 s < pace 120 s
}

TEST(track_policy_a_still_green_animal_doubles_the_period_up_to_240s_and_never_in_track) {
  TrackPolicy p; PolicyIn x = in(100); x.stationary = true; PolicyOut o = p.decide(x); CHECK(o.mode == TrackMode::APPROACH); CHECK_EQ(o.periodMs, 120000);
  x = in(160); x.stationary = true; o = p.decide(x); CHECK_EQ(o.periodMs, 240000);
  x = in(150); x.stationary = true; o = p.decide(x); CHECK_EQ(o.periodMs, 220000);
  x = in(100); x.stationary = false; o = p.decide(x); CHECK_EQ(o.periodMs, 60000);
  x = in(20); x.stationary = true; o = p.decide(x); CHECK(o.mode == TrackMode::TRACK);               // being close to the border is never relaxed
  x = in(100); x.stationary = true; x.zoneNotGreen = true; o = p.decide(x); CHECK(o.mode == TrackMode::TRACK);
  p.reset(); x = in(700); x.stationary = true; o = p.decide(x); CHECK_EQ(o.periodMs, 600000);                  // DEEP is not touched
}

TEST(track_policy_fail_closed_inputs_and_special_modes) {
  TrackPolicy p; PolicyOut o;
  for (float d : {NAN, -5.f, 1e9f, INFINITY}) { PolicyIn x = in(d); o = p.decide(x); CHECK(o.mode == TrackMode::TRACK); p.reset(); }   // the most cautious: TRACK with a usable fence
  { PolicyIn x = in(NAN); x.distKnown = false; o = p.decide(x); CHECK(o.mode == TrackMode::TRACK); p.reset(); }
  { PolicyIn x = in(NAN); x.fenceUsable = false; o = p.decide(x); CHECK(o.mode == TrackMode::NO_PROTECTION); CHECK_EQ(o.periodMs, 300000); CHECK(!o.continuous); CHECK(!o.protectionWeak); }   // no fence: no TRACK
  { PolicyIn x = in(40); x.signalsInhibited = true; o = p.decide(x); CHECK(o.mode == TrackMode::NO_PROTECTION); CHECK_EQ(o.periodMs, 300000); CHECK(o.protectionWeak); CHECK(o.sysState == qc::SysState::OTHER); }
  { PolicyIn x = in(40); x.manual = true; o = p.decide(x); CHECK(o.mode == TrackMode::NO_PROTECTION); CHECK(!o.protectionWeak); }
  { PolicyIn x = in(40); x.battery = BatteryState::LOW; o = p.decide(x); CHECK(o.mode == TrackMode::LOW_POWER); CHECK_EQ(o.periodMs, 120000); CHECK(!o.continuous); CHECK(o.protectionWeak); }
  { PolicyIn x = in(40); x.battery = BatteryState::CRITICAL; o = p.decide(x); CHECK(o.mode == TrackMode::CRITICAL); CHECK(!o.gnssOn); CHECK_EQ(o.periodMs, 900000); }
  { PolicyIn x = in(40); x.battery = BatteryState::CUTOFF; o = p.decide(x); CHECK(o.mode == TrackMode::CRITICAL); }
  CHECK_EQ(p.uplinkEveryMs(TrackMode::TRACK, 300000), 120000); CHECK_EQ(p.uplinkEveryMs(TrackMode::TRACK, 60000), 120000);   // never faster than 120 s in TRACK
  CHECK_EQ(p.uplinkEveryMs(TrackMode::DEEP, 300000), 300000); CHECK_EQ(p.uplinkEveryMs(TrackMode::CRITICAL, 300000), 900000);
}

TEST(gnss_budget_token_bucket_refills_with_powered_time_charges_every_ms_and_survives_garbage_and_wrap) {
  GnssBudgetRecord r; memset(&r, 0xA5, sizeof r); GnssBudget b; b.attach(&r, nullptr, 1000);          // garbage and no copy: a third of the reserve
  CHECK_EQ(b.levelSec(), 600); CHECK(!b.empty());
  b.tick(1000, 100000); CHECK_EQ(b.levelSec(), 500);                                                  // 100 s of receiver time
  b.tick(2000, 0); CHECK(b.levelSec() >= 600 && b.levelSec() <= 615);                                // +1000 s powered x 0.1146 = +114.6 s
  b.tick(100000, 0); CHECK_EQ(b.levelSec(), 1800);                                                    // the burst reserve is the capacity
  b.tick(100000, 2000000); CHECK(b.empty()); CHECK_EQ(b.levelSec(), 0);                              // charged beyond the level: empty, never negative
  b.tick(100100, 0); CHECK(b.empty());                                                                // 100 s refill = 11.5 s: not enough to resume (120 s hysteresis)
  b.tick(100000 + 2000, 0); CHECK(b.empty()); CHECK(b.levelSec() < 120); CHECK(b.levelTicksSigned() > 0);   // the 200 s debt is paid back, 29 s are left: still below the 120 s resume level
  b.tick(100000 + 4000, 0); CHECK(!b.empty()); CHECK(b.levelSec() >= 130);                            // 4000 s = +458 s: debt gone and above the 120 s resume level
  // every millisecond counts: a thousand 1 ms charges equal one second
  GnssBudgetRecord q; GnssBudget c; c.attach(&q, nullptr, 0); const uint32_t before = c.levelTicks(); for (int i = 0; i < 1000; i++) c.tick(0, 1); CHECK_EQ(before - c.levelTicks(), 86400u);
  // sheep refill
  { GnssBudgetParams sp; sp.refillSecPerDay = 16200; GnssBudgetRecord w; memset(&w, 0, sizeof w); GnssBudget s2(sp); s2.attach(&w, nullptr, 0); CHECK_EQ(s2.paceMicro(), 187500u); s2.tick(0, 600000); s2.tick(86400, 0); CHECK_EQ(s2.levelSec(), 1800); }
  CHECK_EQ(c.paceMicro(), 114583u);
  // validity, copy fallback, a copy from the future (the powered-seconds counter restarted lower) re-bases and refills nothing
  CHECK(GnssBudget::valid(q, 1800u * 86400u)); GnssBudgetRecord copy = q; q.check ^= 1; CHECK(!GnssBudget::valid(q, 1800u * 86400u));
  GnssBudgetRecord g; memset(&g, 0xFF, sizeof g); GnssBudget d; d.attach(&g, &copy, 50); CHECK_EQ(d.levelSec(), c.levelSec());
  GnssBudgetRecord fut = copy; fut.lastRunSec = 900000; fut.levelTicks = 100u * 86400u; fut.check = qc::crc32((const uint8_t*)&fut, offsetof(GnssBudgetRecord, check));
  GnssBudgetRecord h; memset(&h, 0xFF, sizeof h); GnssBudget e; e.attach(&h, &fut, 10); CHECK_EQ(e.levelSec(), 100); e.tick(20, 0); CHECK(e.levelSec() >= 101 && e.levelSec() <= 102);   // refills from the NEW base, not stalled until 900000
  // wrap of the 32-bit powered-seconds counter
  GnssBudgetRecord k; memset(&k, 0, sizeof k); GnssBudget f; f.attach(&k, nullptr, 0xFFFFFFF0u); const uint32_t lv = f.levelTicks(); f.tick(0x00000010u, 0); CHECK_EQ(f.levelTicks() - lv, 32u * 9900u);
  // persistence: only consumption makes a request, at most every 600 powered seconds
  GnssBudgetRecord m; memset(&m, 0, sizeof m); GnssBudget n; n.attach(&m, nullptr, 0); CHECK(n.takePersistRequest(0));     // fresh record from the fallback is dirty: written once
  CHECK(!n.takePersistRequest(5)); n.tick(10, 5000); CHECK(!n.takePersistRequest(10)); CHECK(n.takePersistRequest(600)); CHECK(!n.takePersistRequest(700));
  n.tick(800, 0); CHECK(!n.takePersistRequest(2000));                                                  // refill alone is re-derived, not written
  GnssBudget det; CHECK(det.empty()); det.tick(5, 5); CHECK(!det.takePersistRequest(5));            // detached: nothing happens
}

TEST(temp_policy_window_hysteresis_jump_nan_and_read_gates) {
  TempPolicy t; CHECK(!t.tempOk());
  t.update(20.0f, 1000); CHECK(t.tempOk()); t.update(30.0f, 1100); t.update(40.0f, 1200); t.update(45.0f, 1300);
  t.update(50.0f, 2000); CHECK(t.tempOk());                       // the edge itself is still inside
  t.update(50.5f, 3000); CHECK(!t.tempOk());                      // above +50
  t.update(48.0f, 4000); CHECK(!t.tempOk());                      // needs 3 C of margin: 47 or less
  t.update(47.0f, 5000); CHECK(t.tempOk());
  for (float v : {40.f, 30.f, 20.f, 10.f, 0.f}) { t.update(v, 5100); }
  CHECK(t.tempOk());
  t.update(-10.0f, 6000); CHECK(t.tempOk()); t.update(-10.1f, 7000); CHECK(!t.tempOk()); t.update(-8.0f, 8000); CHECK(!t.tempOk()); t.update(-7.0f, 9000); CHECK(t.tempOk());
  t.update(NAN, 10000); CHECK(!t.tempOk()); CHECK(!t.haveReading());
  t.update(20.0f, 11000); CHECK(t.tempOk());                      // a valid value after NaN recovers (no jump reference after NaN)
  t.update(-45.0f, 12000); CHECK(!t.tempOk()); t.update(90.0f, 13000); CHECK(!t.tempOk()); t.update(INFINITY, 14000); CHECK(!t.tempOk());
  t.update(20.0f, 15000); CHECK(t.tempOk()); t.update(31.0f, 16000); CHECK(!t.tempOk());     // a jump of more than 10 C between adjacent readings
  t.update(31.5f, 17000); CHECK(t.tempOk());                       // next to the new value: accepted
  t.readFailed(); CHECK(!t.tempOk());
  // read gates: >= 5 s after wake, >= 2 s after TX, never during TX
  CHECK(!t.mayRead(1004, 1000, false, false, 0)); CHECK(t.mayRead(6000, 1000, false, false, 0));
  CHECK(!t.mayRead(6000, 1000, true, true, 5000)); CHECK(!t.mayRead(6999, 1000, false, true, 5000)); CHECK(t.mayRead(7000, 1000, false, true, 5000));
  CHECK(t.mayRead(0x00000100u, 0xFFFFFF00u, false, false, 0) == false);   // wrap-safe: 0x200 ms after wake
  CHECK(t.mayRead(0x00002000u, 0xFFFFFF00u, false, false, 0));
}

TEST(temp_policy_a_value_stuck_for_24h_is_a_diagnostic_and_does_not_change_tempOk) {
  TempPolicy t; uint32_t now = 0; bool stuck = false;
  for (int i = 0; i < 24 * 60 * 2 + 5; i++) { t.update(21.04f - (i % 2 ? 0.0f : 0.01f), now); now += 30000; if (t.stuckDiagnostic()) stuck = true; }   // 21.0 and 21.1? both round to 21.0
  CHECK(stuck); CHECK(t.tempOk());
  t.update(22.0f, now); CHECK(!t.stuckDiagnostic());
  TempPolicy u; for (int i = 0; i < 24 * 60 * 2 + 5; i++) { u.update(21.0f + 0.1f * (float)(i % 3), (uint32_t)i * 30000u); } CHECK(!u.stuckDiagnostic());
}

TEST(signal_exec_caps_duration_arms_timer_first_and_refuses_while_active) {
  FakeAct a; FakeTimer t; FakeClock c; ActuatorRtcFlag f; ActuatorRtcFlag::set(&f, false); SignalExec x(&a, &t, &c, &f);
  CHECK(x.start(ActuatorKind::SOUND, 60000, 2700)); CHECK_EQ(a.lastDur, 2000); CHECK(t.armed && t.ms == 2000); CHECK(x.active()); CHECK(ActuatorRtcFlag::wasOn(f));
  CHECK(!x.start(ActuatorKind::VIBRATION, 100, 0)); CHECK_EQ(a.starts, 1);                            // one at a time, never together
  x.onTimer(); CHECK(!a.on); CHECK(!x.active()); CHECK(!t.armed); CHECK(!ActuatorRtcFlag::wasOn(f));
  CHECK(x.start(ActuatorKind::VIBRATION, 65535, 0)); CHECK_EQ(a.lastDur, 3000); CHECK_EQ(t.ms, 3000); x.stopAll();
  CHECK(!x.start(ActuatorKind::SOUND, 0, 2700)); CHECK(!x.active()); CHECK(!ActuatorRtcFlag::wasOn(f));  // zero length: nothing
  const int stops = a.stops; x.stopAll(); x.stopAll(); CHECK(a.stops >= stops + 2); CHECK(!a.on);      // idempotent, and it really commands the driver every time
  a.okStart = false; CHECK(!x.start(ActuatorKind::SOUND, 500, 2700)); CHECK(!x.active()); CHECK(!t.armed); CHECK(!ActuatorRtcFlag::wasOn(f));   // pins unverified: no start, nothing left armed
}

TEST(signal_exec_guard_stops_at_deadline_plus_150ms_even_when_the_timer_is_lost) {
  FakeAct a; FakeTimer t; FakeClock c; ActuatorRtcFlag f; ActuatorRtcFlag::set(&f, false); SignalExec x(&a, &t, &c, &f);
  c.t = 5000; CHECK(x.start(ActuatorKind::SOUND, 1000, 2700));                                         // deadline 6000, the timer callback never comes
  c.t = 6149; x.guardCheck(); CHECK(a.on && x.active());
  c.t = 6150; x.guardCheck(); CHECK(!a.on && !x.active()); CHECK_EQ(x.deadlineStops(), 1); CHECK(!ActuatorRtcFlag::wasOn(f));
  a.on = true; x.guardCheck(); CHECK(!a.on);                                                           // something runs that SignalExec did not start: silence
  c.t = 0xFFFFFF00u; CHECK(x.start(ActuatorKind::VIBRATION, 3000, 0)); c.t = 0x00000100u; x.guardCheck(); CHECK(a.on); c.t = 0x00000C00u; x.guardCheck(); CHECK(!a.on);   // wrap
  FakeAct b; FakeTimer t2; SignalExec y(&b, &t2, &c, &f); c.t = 100; CHECK(y.start(ActuatorKind::SOUND, 500, 1)); b.on = false; y.guardCheck(); CHECK(!y.active());   // the driver stopped by itself
}

TEST(actuator_rtc_flag_garbage_is_unset_and_boot_check_adds_one_crash_after_non_power_on_resets) {
  ActuatorRtcFlag f; memset(&f, 0xFF, sizeof f); CHECK(!ActuatorRtcFlag::wasOn(f));
  memset(&f, 0, sizeof f); CHECK(!ActuatorRtcFlag::wasOn(f));
  ActuatorRtcFlag::set(&f, true); CHECK(ActuatorRtcFlag::wasOn(f)); f.on = 7; CHECK(!ActuatorRtcFlag::wasOn(f)); f.on = 1; f.check ^= 1; CHECK(!ActuatorRtcFlag::wasOn(f));
  struct Case { ResetKind k; bool powerOn; bool flag; int extra; };
  const Case cs[] = {{ResetKind::CRASH, false, true, 1}, {ResetKind::CLEAN, false, true, 1}, {ResetKind::POWER_ON, true, true, 0}, {ResetKind::CRASH, false, false, 0}};
  for (const Case& c : cs) {
    BootLoopRecord r; memset(&r, 0, sizeof r); BootLoopGuard g; g.onBoot(&r, nullptr, c.k); const uint32_t before = g.crashTotal();
    ActuatorRtcFlag fl; ActuatorRtcFlag::set(&fl, c.flag);
    const bool was = collarActuatorBootCheck(&fl, c.powerOn, &g, &r);
    CHECK(was == c.flag); CHECK_EQ(g.crashTotal(), before + (uint32_t)c.extra); CHECK(!ActuatorRtcFlag::wasOn(fl));   // the flag is always cleared
  }
  // three reboots, each with the motor on: 3 x (reset + extra) = 6 crashes within the window -> SAFE, where plain resets would need 5
  BootLoopRecord r; memset(&r, 0, sizeof r); BootLoopGuard g; g.onBoot(&r, nullptr, ResetKind::POWER_ON); CHECK(!g.safe());
  for (int i = 0; i < 3; i++) { BootLoopGuard h; h.onBoot(&r, nullptr, ResetKind::CRASH); ActuatorRtcFlag fl; ActuatorRtcFlag::set(&fl, true); collarActuatorBootCheck(&fl, false, &h, &r); if (i < 2) CHECK(!h.safe()); else CHECK(h.safe()); }
  { BootLoopRecord r2; memset(&r2, 0, sizeof r2); BootLoopGuard h; h.onBoot(&r2, nullptr, ResetKind::CRASH); CHECK(!h.safe()); }
}

TEST(gnss_watch_inhibits_at_3s_stops_once_and_power_cycles_at_60s_only_in_track) {
  GnssWatch w; w.sessionStart(1000);
  GnssWatchVerdict v = w.poll(3999, 60000); CHECK(!v.inhibit && !v.stopActuators);
  v = w.poll(4000, 60000); CHECK(v.inhibit && v.stopActuators && !v.powerCycle);
  v = w.poll(5000, 60000); CHECK(v.inhibit && !v.stopActuators);                                      // stopAll is requested once per gap
  v = w.poll(60999, 60000); CHECK(!v.powerCycle); v = w.poll(61000, 60000); CHECK(v.powerCycle); v = w.poll(62000, 60000); CHECK(!v.powerCycle);
  w.powerCycled(62000); CHECK_EQ(w.powerCycles(), 1); v = w.poll(64999, 60000); CHECK(!v.inhibit); v = w.poll(65000, 60000); CHECK(v.inhibit && v.stopActuators);
  w.epochAccepted(70000); v = w.poll(72999, 0); CHECK(!v.inhibit); v = w.poll(73000, 0); CHECK(v.inhibit); v = w.poll(500000, 0); CHECK(!v.powerCycle);   // 0 = never cycle (intermittent sessions)
  w.sessionEnd(); CHECK(!w.active());
  GnssWatch x; x.sessionStart(0xFFFFFF00u); v = x.poll(0x00000F00u, 0); CHECK(v.inhibit);          // wrap
}

TEST(d5_flags_exist_with_the_agreed_values_and_the_reserved_mask_is_e0) {
  CHECK_EQ(qc::TF_PROTECTION_WEAK, 0x08); CHECK_EQ(qc::TF_SIGNALLED, 0x10);
  uint8_t b[32]; qc::Payload p; p.type = 0x01; p.tel = qc::Telemetry(); memset(&p.tel, 0, sizeof p.tel); p.tel.flags = 0x1F; const size_t n = qc::encodePayload(p, b, sizeof b); CHECK_EQ(n, 23);
  qc::Payload q; CHECK(qc::decodePayload(0x01, b, n, &q)); CHECK_EQ(q.tel.flags, 0x1F);
  for (int bit = 5; bit < 8; bit++) { b[22] = (uint8_t)(1u << bit); CHECK(!qc::decodePayload(0x01, b, n, &q)); }
}
