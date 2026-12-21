// P3 scenarios judged from OUTSIDE the application: the pin timeline of the actuator driver, the frames on the air, the power state of the receiver and
// the radio. Rig: collar_rig.h. Host-tested only; nothing here ran on a board.
#include "collar_rig.h"
#include "app/budget.h"
#include "app/guard_core.h"
#include "app/radio_restart.h"
#include <math.h>

namespace {
// Moves the simulated animal towards a target distance at a bounded speed (the zone filter rejects > 8 m/s as a jump).
struct Walker {
  double cur; uint32_t lastT = 0; double speed;
  Walker(double d0, double mps) : cur(d0), speed(mps) {}
  double step(uint32_t t, double target) { const double dt = (double)(uint32_t)(t - lastT) / 1000.0; lastT = t; const double m = speed * dt; if (target > cur) cur = cur + m > target ? target : cur + m; else cur = cur - m < target ? target : cur - m; return cur; }
};
}  // namespace

TEST(scn_full_track_inside_border_outside_and_back_pin_timeline) {
  Rig r(true, true); r.installFence();
  struct Ph { uint32_t until; double d; };
  const Ph ph[] = {{150000, 150}, {330000, 3}, {450000, -8}, {570000, 15}, {2000000, 150}};
  Walker wk(150, 6.0); std::vector<std::pair<uint32_t, double>> hist; uint32_t writesAtStart = 0; bool sawTrack = false;
  struct St { ActuatorKind k; uint32_t at; }; std::vector<St> starts;
  r.act.onStart = [&]() { writesAtStart = (uint32_t)r.be.writes; starts.push_back({r.act.kind, r.w.ms() - 1000u}); };
  r.mover = [&](uint32_t t) { double tgt = 150; for (const Ph& p : ph) if (t < p.until) { tgt = p.d; break; } const double d = wk.step(t, tgt); r.gnss.setD(d); hist.push_back({t, d}); };
  r.perStep = [&]() { if (r.act.on) CHECK_EQ((uint32_t)r.be.writes, writesAtStart); if (r.app.mode() == TrackMode::TRACK) sawTrack = true; };   // no flash write while a pin is high
  r.run(1100000);
  CHECK(sawTrack); CHECK(!starts.empty());
  bool sound = false, vib = false; uint32_t lastStart = 0;
  for (const St& s : starts) {
    if (s.k == ActuatorKind::SOUND) sound = true; else vib = true;
    lastStart = s.at;
    double mn = 1e9; for (auto& h : hist) if (h.first + 8000u >= s.at && h.first <= s.at) mn = h.second < mn ? h.second : mn;
    CHECK(mn <= 20.5);                                                                            // never a signal while the animal was GREEN for the last 8 s
    CHECK(s.at >= 150000);                                                                        // nothing while it was deep inside
  }
  CHECK(sound); CHECK(vib); CHECK(!r.act.bothOn);
  CHECK(lastStart <= 570000u + 12000u);                                                           // it came back to GREEN at ~585 s: silence from there on
  CHECK(r.app.mode() == TrackMode::APPROACH); CHECK(!r.app.plan().continuous);                    // TRACK was left again (exit at 40 m, 3 epochs)
  for (size_t i = 1; i < r.act.log.size(); i++) CHECK(r.act.log[i].startMs >= r.act.log[i - 1].stopMs);   // one pin at a time
}

TEST(scn_zone_improves_before_the_vibration_so_the_motor_never_starts) {
  auto run = [](bool improve, int* vibStarts, int* soundStarts, uint32_t* cancelled) {
    Rig r(true, true); r.installFence(); r.gnss.setD(3); bool go = false; Walker wk(3, 7.0);
    r.act.onStart = [&]() { if (r.act.kind == ActuatorKind::SOUND && improve) go = true; };
    r.mover = [&](uint32_t t) { r.gnss.setD(go ? wk.step(t, 60) : (wk.lastT = t, 3.0)); };
    int v = 0, snd = 0; r.run(300000);
    for (const auto& a : r.act.log) { if (a.kind == ActuatorKind::VIBRATION) v++; else snd++; }
    *vibStarts = v; *soundStarts = snd; *cancelled = r.app.vibCancelled();
  };
  int v0, s0, v1, s1; uint32_t c0, c1;
  run(false, &v0, &s0, &c0); run(true, &v1, &s1, &c1);
  CHECK(s0 >= 1); CHECK(v0 >= 1);                                                                 // control: the full sound-then-motor sequence happens
  CHECK(s1 >= 1); CHECK_EQ(v1, 0); CHECK(c1 >= 1);                                                // the animal got better during the sound: the motor does not start blind
}

TEST(scn_a_sound_that_did_not_start_means_no_vibration) {
  Rig r(true, true); r.installFence(); r.gnss.setD(3); r.act.soundFails = true; r.run(300000);
  CHECK_EQ(r.act.starts, 0); CHECK(!r.act.on);                                                    // the pin never went high: not for the sound, not for the motor
}

TEST(scn_track_without_a_fix_ends_when_the_gnss_budget_is_empty_and_then_runs_at_the_pace) {
  Rig r(true, true); r.presetBudget(200); r.installFence(); r.gnss.setD(25);
  r.run(45000);                                                                                    // a fix: the clock becomes valid, TRACK starts
  CHECK(r.app.mode() == TrackMode::TRACK); CHECK(r.gnss.on);
  r.gnss.mute = true;                                                                              // from now on: no epoch at all (a receiver under a roof, a dead antenna)
  r.run(80000);
  CHECK(r.app.mode() == TrackMode::TRACK); CHECK(r.gnss.on); CHECK(r.app.gnssPowerCycles() >= 1u); // still continuous: the 60 s power cycle was tried
  r.run(200000);                                                                                   // the 200 s reserve is gone at ~226 s after the start
  CHECK(!r.gnss.on); CHECK(!r.app.sessionActive()); CHECK(r.app.budgetEmpty()); CHECK(r.app.mode() == TrackMode::EXHAUSTED);
  const uint32_t on0 = r.app.gnssOnMs(); const size_t starts0 = r.gnss.onAt.size();
  r.run(1200000);
  CHECK(r.app.gnssOnMs() - on0 <= 1200000u / 1000u * 125u + 50000u);                                // ~11.5 % refill pace + one session of slack (a no-fix session ends at 45 s)
  CHECK(r.gnss.onAt.size() - starts0 <= 6u);
  for (size_t i = starts0 + 1; i < r.gnss.onAt.size(); i++) CHECK(r.gnss.onAt[i] - r.gnss.onAt[i - 1] >= 190000u);
  CHECK(r.app.sessionTimeouts() >= 1u);
  // the same with a battery that drops to CRITICAL: the receiver goes off within a reading period even though there is no epoch to re-plan on
  Rig q(true, true); q.installFence(); q.gnss.setD(25); q.run(45000); CHECK(q.gnss.on); q.gnss.mute = true; q.run(20000); CHECK(q.gnss.on);
  q.batt.mv = 3300; q.run(90000); CHECK(!q.gnss.on); CHECK(q.app.mode() == TrackMode::CRITICAL);
}

TEST(scn_the_guard_pause_protocol_and_liveness) {
  struct Act : IActuators { bool pin = false; int starts = 0; bool start(ActuatorKind, uint16_t, uint16_t) override { pin = true; starts++; return true; } void stopAll() override { pin = false; } bool anyActive() override { return pin; } };
  struct Tm : IOneShotTimer { bool armed = false; void arm(uint32_t) override { armed = true; } void cancel() override { armed = false; } };
  struct Ck : IClock { uint32_t t = 1000; uint32_t ms() override { return t; } uint64_t us() override { return (uint64_t)t * 1000u; } };
  Act a; Tm tm; Ck c; ActuatorRtcFlag f; ActuatorRtcFlag::set(&f, false); SignalExec x(&a, &tm, &c, &f); GuardCore g(&x, &a);
  // (1) no request: the guard never confirms
  g.beat(c.t); g.step(c.t); CHECK(!g.paused());
  // (2) request while idle: confirmed on the next pass; sleep is allowed only then
  g.setPauseRequest(true); CHECK(!g.paused()); g.step(c.t); CHECK(g.paused());
  // (3) a long sleep (appTask silent for 10 s, guard stopped): no false stop on waking, the liveness clock restarts
  c.t += 10000; g.setPauseRequest(false); g.step(c.t); CHECK(!g.paused()); CHECK_EQ(g.staleStops(), 0u); CHECK_EQ(g.resumes(), 1u);
  c.t += 2900; g.step(c.t); CHECK_EQ(g.staleStops(), 0u);                                          // still inside the 3 s liveness window counted from the wake
  g.beat(c.t); c.t += 1000; g.step(c.t); CHECK_EQ(g.staleStops(), 0u);
  // (4) an actuator running: the guard refuses to confirm the pause (no sleep with a pin high)
  CHECK(x.start(ActuatorKind::VIBRATION, 3000, 0)); g.setPauseRequest(true); g.step(c.t); CHECK(!g.paused()); g.setPauseRequest(false);
  // (5) appTask hangs with the motor on: more than 3 s without a beat -> the guard drives the pin low at once, every pass
  g.beat(c.t); a.pin = true; tm.armed = true; c.t += 3001; g.step(c.t); CHECK(!a.pin); CHECK(g.appStale()); CHECK(g.staleStops() >= 1u);
  a.pin = true; c.t += 20; g.step(c.t); CHECK(!a.pin);                                              // and again
  g.beat(c.t); c.t += 20; g.step(c.t); CHECK(!g.appStale());                                         // it reports again: normal
  // (6) the deadline path of SignalExec still works under the guard (deadline + 150 ms)
  CHECK(x.start(ActuatorKind::SOUND, 1000, 2700)); g.beat(c.t); c.t += 1149; g.beat(c.t); g.step(c.t); CHECK(a.pin); c.t += 1; g.beat(c.t); g.step(c.t); CHECK(!a.pin);
  // (7) the request raised between the app's decision and the sleep when an actuator starts in between: the pause is never confirmed while it runs
  g.setPauseRequest(true); CHECK(x.start(ActuatorKind::VIBRATION, 500, 0)); g.step(c.t); CHECK(!g.paused());
}

TEST(scn_the_budget_survives_a_power_cycle_and_a_pending_write_is_never_lost_to_a_running_actuator) {
  Rig r(true, true); r.installFence(); r.gnss.setD(25); r.run(900000);
  CHECK(r.persistWrites >= 1);                                                                     // the loop wrote the copy
  GnssBudgetRecord copy; CHECK(GnssBudget::loadCopy(&r.be, &copy)); CHECK(GnssBudget::valid(copy, 1800u * 86400u));
  CHECK(copy.levelTicks / 86400u <= 600u);                                                         // it was charged
  CHECK(!r.app.persistPending() || r.app.sleepInputs(r.w.ms(), true).flashWritePending);
  // a power cycle: RTC garbage, the copy comes back from qcnv: NOT a full tank
  Rig q(true, true); q.bcopy = copy; q.installFence(); q.gnss.setD(300); q.run(1000);
  CHECK(q.app.budgetSec() <= copy.levelTicks / 86400u + 2u); CHECK(q.app.budgetSec() + 2u >= copy.levelTicks / 86400u - 1u);
  // the request outlives an actuator: nothing is written while a pin is high, and it is written as soon as it is quiet
  Rig p(true, true); p.installFence(); p.gnss.setD(300); p.app.step(); CHECK(p.app.persistPending());
  p.act.on = true; p.act.autoOff = false; p.act.dur = 60000; p.act.startMs = p.w.ms();
  CHECK_EQ(p.app.persistIfDue(&p.be), 0); CHECK(p.app.persistPending()); CHECK(!p.app.flashWriteAllowed());
  p.act.on = false; CHECK(p.app.flashWriteAllowed()); CHECK(p.app.persistIfDue(&p.be) >= 1); CHECK(!p.app.persistPending());
  GnssBudgetRecord got; CHECK(GnssBudget::loadCopy(&p.be, &got));
  // and a collar that has nothing to write may sleep: the flag is not stuck high (review item 2)
  p.run(5000); SleepInputs si = p.app.sleepInputs(p.w.ms(), true); CHECK(!si.flashWritePending || p.app.persistPending());
}

TEST(scn_a_collar_without_a_radio_runs_without_uplinks_does_not_spin_and_does_not_fail) {
  Rig r(true, true, 1000, 5, false); r.installFence(); r.gnss.setD(300);
  r.run(1200000);
  CHECK(!r.app.radioUsable()); CHECK(r.mac.unavailable()); CHECK(!r.mac.failed()); CHECK_EQ(r.app.uplinks(), 0u); CHECK(r.radio.tx.empty()); CHECK_EQ(r.radio.inits, 0);
  CHECK(r.app.sessionsStarted() >= 2); CHECK(r.app.samples() >= 2);                                  // the collar still does its job
  CHECK(!r.guard.safe()); CHECK(r.steps < 5000);                                                     // 20 min: the old code woke every 20 ms (60000 steps)
}

TEST(scn_lbt_busy_channel_never_blocks_a_step_longer_than_the_proven_window_bound) {
  Rig r(true, false); r.installFence(); r.gnss.setD(300);
  r.radio.injectBusy(1000000ull * 50, 1000000ull * 400);                                            // busy for minutes: pauses and give-ups
  r.run(900000);
  CHECK(r.radio.cads >= 3); CHECK(r.app.uplinks() >= 1);                                             // after the channel clears the uplinks go out
  CHECK(r.maxStepMs <= kWindowWorstMs + kOtherStepWorkMs);                                           // every step, including the ones that met a busy channel
  CHECK(r.maxStepMs + kWdtMarginMs <= kTaskWdtMs);                                                   // inside the watchdog period with the 3 s margin of budget.h
}

TEST(scn_the_millisecond_counter_wraps_at_49_7_days_and_the_run_seconds_keep_counting) {
  Rig r(true, true, 0xFFFFFFFFu - 100000u); r.installFence(); r.gnss.setD(300);
  uint32_t last = 0; bool monotonic = true; r.perStep = [&]() { if (r.rec.runSec < last) monotonic = false; last = r.rec.runSec; };
  r.run(400000);
  CHECK(r.w.ms() < 400000u);                                                                         // the clock wrapped
  CHECK(monotonic); CHECK(r.rec.runSec >= 395u && r.rec.runSec <= 401u);
  // the guard itself: 50 days of uptime in one call is 4.32 million seconds, not the 32-bit remainder
  BootLoopRecord rec; memset(&rec, 0, sizeof rec); BootLoopGuard g; g.onBoot(&rec, nullptr, ResetKind::POWER_ON);
  g.onUptime(&rec, 50ull * 86400ull * 1000ull); CHECK_EQ(rec.runSec, 50u * 86400u);
  g.onUptime(&rec, 50ull * 86400ull * 1000ull + 3000ull); CHECK_EQ(rec.runSec, 50u * 86400u + 3u);
  // SAFE ends after 6 h of running even when the boot is older than the 32-bit millisecond range
  BootLoopRecord r2; memset(&r2, 0, sizeof r2); for (int i = 0; i < 5; i++) { BootLoopGuard a; a.onBoot(&r2, nullptr, ResetKind::CRASH); a.onUptime(&r2, 1000); }
  BootLoopGuard h; h.onBoot(&r2, nullptr, ResetKind::CRASH); CHECK(h.safe()); h.onUptime(&r2, 60ull * 86400ull * 1000ull); CHECK(!h.safe());
}

TEST(scn_an_unreadable_battery_is_unknown_signals_off_never_cutoff) {
  Rig r(true, true); r.installFence(); r.gnss.setD(3); r.batt.mv = 0; r.run(2000000);
  CHECK(r.app.batteryState() == BatteryState::UNKNOWN); CHECK(!r.app.cutoffRequested()); CHECK_EQ(r.act.starts, 0);
  const qc::Telemetry* t = r.queue.peekNewest(); CHECK(t && (t->flags & qc::TF_LOW_BATT) && (t->flags & qc::TF_PROTECTION_WEAK)); CHECK_EQ(t->batteryMv, 0);
}

TEST(scn_cutoff_switches_gnss_and_radio_off_before_deep_sleep) {
  Rig r(true, false); r.installFence(); r.gnss.setD(300); r.batt.mv = 3000;
  for (int i = 0; i < 100 && !r.app.cutoffRequested(); i++) r.run(30000);
  CHECK(r.app.cutoffRequested());
  const int sleeps = r.radio.sleeps; r.app.enterCutoff();
  CHECK(!r.gnss.on); CHECK(!r.app.sessionActive()); CHECK(!r.act.on); CHECK(r.radio.sleeps > sleeps);
}

TEST(scn_radio_restart_policy_is_bounded_counted_and_forgives_a_stable_hour) {
  RadioRestartRecord rec; memset(&rec, 0xFF, sizeof rec); RadioRestartPolicy::onBoot(&rec, false); CHECK(RadioRestartPolicy::valid(rec)); CHECK_EQ(rec.count, 0u);
  CHECK(RadioRestartPolicy::onRadioFail(&rec, 100)); CHECK(RadioRestartPolicy::onRadioFail(&rec, 110)); CHECK(RadioRestartPolicy::onRadioFail(&rec, 120));
  CHECK(!RadioRestartPolicy::onRadioFail(&rec, 130));                                                // the fourth failure in a row: stay up without a radio
  CHECK(!RadioRestartPolicy::onRadioFail(&rec, 140));
  CHECK(RadioRestartPolicy::onRadioFail(&rec, 140 + 3600));                                          // an hour of stable running clears the count
  RadioRestartPolicy::onBoot(&rec, true); CHECK_EQ(rec.count, 0u);                                   // a power-on starts clean
  rec.count ^= 1; CHECK(!RadioRestartPolicy::valid(rec));
}

TEST(scn_budget_h_compile_time_proofs_are_in_place) {
  CHECK(kWindowWorstMs + kOtherStepWorkMs + kWdtMarginMs <= kTaskWdtMs); CHECK(kMaxSleepChunkMs <= 10000u); CHECK(kCadMaxMs < kGuardLivenessMs);
  printf("  sizeof(CollarApp) = %u B, TelemetryQueue = %u B, CollarLink = %u B, Governor = %u B\n", (unsigned)sizeof(CollarApp), (unsigned)sizeof(qc::TelemetryQueue), (unsigned)sizeof(qc::CollarLink), (unsigned)sizeof(qc::Governor));
}

// 60 simulated days of a cow in a pen (the diamond of the rig: 257 m deep in the middle). The animal grazes with a random walk, and once a day it
// spends 20 minutes at the fence line. Judged from outside: receiver power, airtime on the air, pin timeline, boot-loop state. The energy model uses the
// plan's provisional figures [П until the bench]: sleep 0.35 mA (D1 threshold), receiver session 31 mA (0.20 mAh per 23 s, MCU awake included), TX 100 mA.
TEST(scn_sixty_days_energy_per_day_no_reboot_no_actuator_over_its_cap) {
  const uint32_t kDays = 60, kDayMs = 86400000u;
  Rig r(true, false, 1000, 11); r.installFence();
  Rng rnd(4242); Walker wk(120, 0.8); double vel = 0.2, target = 120; uint64_t nextTurn = 0, tAbs = 0, lastDayIdx = 1000; uint32_t lastRaw = 0, lastWalkT = 0, hoverStartInDay = 0;
  std::vector<uint32_t> gnssAtDayEnd, startsAtDayEnd; uint64_t nextDay = kDayMs;
  uint32_t signalsToday = 0, maxSignalsDay = 0; uint64_t txUsTotal = 0;
  r.act.onStart = [&]() { signalsToday++; };
  uint64_t sleepEntries = 0, sleepMsSum = 0;
  r.perStep = [&]() { const SleepInputs si = r.app.sleepInputs(r.w.ms(), true); if (SleepGate::maySleep(si)) { sleepEntries++; sleepMsSum += si.msToNextEvent; } };   // what appTask would do after this step
  r.mover = [&](uint32_t t32) {
    tAbs += (uint32_t)(t32 - lastRaw); lastRaw = t32; const uint64_t t = tAbs;     // 64-bit time: the 32-bit millisecond counter wraps at 49.7 days inside this run
    if (t >= nextTurn) { nextTurn = t + 20000 + rnd.below(120000); const uint32_t k = rnd.below(5); vel = k == 0 ? 0.0 : k == 1 ? 0.2 : k == 2 ? -0.2 : k == 3 ? 0.8 : -0.8; }
    const uint64_t dayIdx = t / kDayMs; const uint32_t dayMs = (uint32_t)(t % kDayMs);
    if (dayIdx != lastDayIdx) { lastDayIdx = dayIdx; hoverStartInDay = 3u * 3600000u + rnd.below(15u * 3600000u); }       // once a day: 20 minutes at the fence line
    const bool hover = dayMs >= hoverStartInDay && dayMs < hoverStartInDay + 20u * 60000u;
    const double dt = (double)(uint32_t)(t32 - lastWalkT) / 1000.0; lastWalkT = t32;
    double d;
    if (hover) d = wk.step(t32, 12.0);
    else { target += vel * dt; if (target < 6) { target = 6; vel = -vel; } if (target > 250) { target = 250; vel = -vel; } d = wk.step(t32, target); }
    r.gnss.setD(d);
    if (t >= nextDay) {
      gnssAtDayEnd.push_back(r.app.gnssOnMs()); startsAtDayEnd.push_back(signalsToday); if (signalsToday > maxSignalsDay) maxSignalsDay = signalsToday; signalsToday = 0; nextDay += kDayMs;
      for (const auto& x : r.radio.tx) { txUsTotal += x.endUs - x.startUs; }
      r.radio.tx.clear();
    }
  };
  // the time base of the gnssOnMs counter is 32-bit: sum per day from the deltas
  for (uint32_t dday = 0; dday < kDays; dday++) r.run(kDayMs);
  for (const auto& x : r.radio.tx) txUsTotal += x.endUs - x.startUs;
  CHECK(gnssAtDayEnd.size() >= kDays - 1);
  double sumMah = 0, worst = 0, sumGnssS = 0; uint32_t prevG = 0;
  for (size_t i = 0; i < gnssAtDayEnd.size(); i++) {
    const uint32_t gms = gnssAtDayEnd[i] - prevG; prevG = gnssAtDayEnd[i]; const double gs = gms / 1000.0; sumGnssS += gs;
    CHECK(gs <= 600.0 + 1800.0 + 9900.0 + 5.0);                                                     // no day beats initial reserve + capacity + refill
    const double mah = 0.35 * 24.0 + gs * 31.0 / 3600.0;                                             // sleep floor + receiver sessions
    sumMah += mah; if (mah > worst) worst = mah;
  }
  const double days = (double)gnssAtDayEnd.size(), txMah = (double)txUsTotal / 1e6 * 100.0 / 3600.0 / days, avg = sumMah / days + txMah;   // TX 100 mA [П]
  CHECK(sumGnssS / days <= 9900.0 + 1800.0 / days + 600.0 / days + 50.0);                           // the long-run mean is the refill rate: the budget works
  // light-sleep overhead on top of the 0.35 mA floor: one wake per sleep chunk, ~3 ms awake at ~25 mA at 80 MHz [П, bench B1/B25]
  const double wakesPerDay = (double)sleepEntries / days, avgChunkMs = sleepEntries ? (double)sleepMsSum / (double)sleepEntries : 0.0, wakeMah = wakesPerDay * 0.003 * 25.0 / 3600.0;
  CHECK(avgChunkMs >= 500.0); CHECK(wakesPerDay <= 30000.0);
  CHECK(!r.guard.safe()); CHECK(!r.mac.failed()); CHECK_EQ(r.app.batteryState() == BatteryState::OK, true);
  CHECK(r.act.maxSound <= 2020 && r.act.maxVib <= 3020); CHECK(!r.act.bothOn); CHECK(maxSignalsDay <= 40u);
  CHECK(r.queue.size() <= 1440u);
  printf("  60-day cow, pen 500 m: receiver %.0f s/day (cap 9900 refill), model %.1f mAh/day avg incl. TX %.2f mAh (worst receiver day %.1f), mean current %.2f mA, 3500 mAh lasts %.1f days; signals/day max %u; uplinks %u; sessions %u; timeouts %u; idle wakes %.0f/day, mean sleep chunk %.0f ms, wake overhead %.3f mAh/day = %.4f mA on top of the 0.35 mA floor\n",
         sumGnssS / days, avg, txMah, worst, avg / 24.0, 3500.0 / avg, maxSignalsDay, r.app.uplinks(), r.app.sessionsStarted(), r.app.sessionTimeouts(), wakesPerDay, avgChunkMs, wakeMah, wakeMah / 24.0);
}
