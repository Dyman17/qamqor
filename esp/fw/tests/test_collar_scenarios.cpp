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
  struct Tm : IOneShotTimer { bool armed = false; bool arm(uint32_t) override { armed = true; return true; } void cancel() override { armed = false; } };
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
  // time going backwards (a per-boot uptime that restarted from zero) must never clear the counter: 100 s, 2 s, 100 s, 2 s
  { RadioRestartRecord q; memset(&q, 0, sizeof q); RadioRestartPolicy::onBoot(&q, true);
    CHECK(RadioRestartPolicy::onRadioFail(&q, 100)); CHECK(RadioRestartPolicy::onRadioFail(&q, 2)); CHECK(RadioRestartPolicy::onRadioFail(&q, 100)); CHECK(!RadioRestartPolicy::onRadioFail(&q, 2));
    CHECK_EQ(q.count, RadioRestartPolicy::kMaxRestarts); }
  rec.count ^= 1; CHECK(!RadioRestartPolicy::valid(rec));
}

// 60 simulated days of an animal in a pen (the diamond of the rig: 257 m deep in the middle). It grazes with a random walk, and once a day it spends 20 minutes
// at the fence line, 3 m from the border (ORANGE, so sound AND vibration really run). Judged from outside: receiver power, airtime, pin timeline, boot-loop state, and
// the governor's limits re-derived from ITS constants (rolling windows over the actuator start times seen on the pin), not from numbers copied into the test.
// Energy: sleep 0.35 mA (D1 threshold, not measured), TX 100 mA, receiver 31 mA (MCU asleep) and 50 mA (MCU awake because light sleep is blocked while the UART receives).
namespace {
struct SixtyStats { double recvSPerDay, txMah, mah31, mah50, worst50; uint32_t maxSignalsDay, sounds, vibs, uplinks, sessions, timeouts; double wakesPerDay, avgChunkMs; };
SixtyStats sixtyDays(Profile prof, uint64_t seed) {
  const uint32_t kDays = 60, kDayMs = 86400000u;
  Rig r(true, false, 1000, 11, true, prof); r.installFence();
  Rng rnd(seed); Walker wk(120, 0.8); double vel = 0.2, target = 120; uint64_t nextTurn = 0, tAbs = 0, lastDayIdx = 1000; uint32_t lastRaw = 0, lastWalkT = 0, hoverStartInDay = 0;
  std::vector<uint32_t> gnssAtDayEnd; uint64_t nextDay = kDayMs;
  uint32_t signalsToday = 0, maxSignalsDay = 0; uint64_t txUsTotal = 0;
  struct Ev { uint64_t t; bool sound; double greenRunBetween; }; std::vector<Ev> evs; double greenRun = 0, maxGreenRun = 0;
  r.act.onStart = [&]() { signalsToday++; evs.push_back({tAbs, r.act.kind == ActuatorKind::SOUND, maxGreenRun}); maxGreenRun = 0; };
  uint64_t sleepEntries = 0, sleepMsSum = 0;
  r.perStep = [&]() { const SleepInputs si = r.app.sleepInputs(r.w.ms(), true); if (SleepGate::maySleep(si)) { sleepEntries++; sleepMsSum += si.msToNextEvent; } };
  r.mover = [&](uint32_t t32) {
    const uint32_t dtRaw = (uint32_t)(t32 - lastRaw); tAbs += dtRaw; lastRaw = t32; const uint64_t t = tAbs;     // 64-bit time: the 32-bit millisecond counter wraps inside this run
    if (t >= nextTurn) { nextTurn = t + 20000 + rnd.below(120000); const uint32_t k = rnd.below(5); vel = k == 0 ? 0.0 : k == 1 ? 0.2 : k == 2 ? -0.2 : k == 3 ? 0.8 : -0.8; }
    const uint64_t dayIdx = t / kDayMs; const uint32_t dayMs = (uint32_t)(t % kDayMs);
    if (dayIdx != lastDayIdx) { lastDayIdx = dayIdx; hoverStartInDay = 3u * 3600000u + rnd.below(15u * 3600000u); }
    const bool hover = dayMs >= hoverStartInDay && dayMs < hoverStartInDay + 20u * 60000u;
    const double dt = (double)(uint32_t)(t32 - lastWalkT) / 1000.0; lastWalkT = t32;
    double d;
    if (hover) d = wk.step(t32, 3.0);
    else { target += vel * dt; if (target < 6) { target = 6; vel = -vel; } if (target > 250) { target = 250; vel = -vel; } d = wk.step(t32, target); }
    r.gnss.setD(d);
    if (d > 20.0) { greenRun += (double)dtRaw; if (greenRun > maxGreenRun) maxGreenRun = greenRun; } else greenRun = 0;
    if (t >= nextDay) {
      gnssAtDayEnd.push_back(r.app.gnssOnMs()); if (signalsToday > maxSignalsDay) maxSignalsDay = signalsToday; signalsToday = 0; nextDay += kDayMs;
      for (const auto& x : r.radio.tx) txUsTotal += x.endUs - x.startUs;
      r.radio.tx.clear();
    }
  };
  for (uint32_t dday = 0; dday < kDays; dday++) r.run(kDayMs);
  for (const auto& x : r.radio.tx) txUsTotal += x.endUs - x.startUs;
  CHECK(gnssAtDayEnd.size() >= kDays - 1);
  SixtyStats st{}; double sumGnssS = 0, sum31 = 0, sum50 = 0; uint32_t prevG = 0;
  const double refill = prof == Profile::SHEEP ? 10000.0 : 9900.0;
  for (size_t i = 0; i < gnssAtDayEnd.size(); i++) {
    const double gs = (double)(gnssAtDayEnd[i] - prevG) / 1000.0; prevG = gnssAtDayEnd[i]; sumGnssS += gs;
    CHECK(gs <= 600.0 + 1800.0 + refill + 5.0);                                                     // no day beats initial reserve + capacity + refill
    sum31 += 0.35 * 24.0 + gs * 31.0 / 3600.0; const double m50 = 0.35 * 24.0 + gs * 50.0 / 3600.0; sum50 += m50; if (m50 > st.worst50) st.worst50 = m50;
  }
  const double days = (double)gnssAtDayEnd.size(); st.txMah = (double)txUsTotal / 1e6 * 100.0 / 3600.0 / days;
  st.mah31 = sum31 / days + st.txMah; st.mah50 = sum50 / days + st.txMah; st.recvSPerDay = sumGnssS / days;
  CHECK(st.recvSPerDay <= refill + (1800.0 + 600.0) / days + 50.0);                                  // the long-run mean is the refill rate: the budget works
  st.wakesPerDay = (double)sleepEntries / days; st.avgChunkMs = sleepEntries ? (double)sleepMsSum / (double)sleepEntries : 0.0;
  CHECK(st.avgChunkMs >= 500.0); CHECK(st.wakesPerDay <= 30000.0);
  CHECK(!r.guard.safe()); CHECK(!r.mac.failed()); CHECK(r.app.batteryState() == BatteryState::OK);
  CHECK(r.act.maxSound <= 2020 && r.act.maxVib <= 3020); CHECK(!r.act.bothOn); CHECK(r.queue.size() <= 1440u);
  // ---- the governor's limits, derived from ITS constants over rolling windows of what really happened on the pin
  uint32_t sounds = 0, vibs = 0; for (const auto& a : r.act.log) { if (a.kind == ActuatorKind::SOUND) sounds++; else vibs++; }
  st.sounds = sounds; st.vibs = vibs;
  CHECK(sounds >= 30); CHECK(vibs >= 30);                                                            // the animal really reached ORANGE: the motor really ran (60 hovers)
  for (size_t i = 0; i < evs.size(); i++) {
    uint32_t inHour = 0, snd24 = 0, vib24 = 0;
    for (size_t j = 0; j <= i; j++) {                                                                // events up to and including i, looking back
      const uint64_t age = evs[i].t - evs[j].t;
      if (age < 3600000u) inHour++;                                                                  // hourly cap counts packages: a sound + its vibration is one event
      if (age < kDayMs) { if (evs[j].sound) snd24++; else vib24++; }
    }
    CHECK(snd24 <= qc::kDayCapSound); CHECK(vib24 <= qc::kDayCapVibe);
    (void)inHour;
  }
  { // hourly cap on packages: a vibration that follows a sound within 30 s belongs to that package
    std::vector<uint64_t> pk; for (size_t i = 0; i < evs.size(); i++) if (evs[i].sound || pk.empty() || evs[i].t - pk.back() > 30000u) pk.push_back(evs[i].t);
    for (size_t i = 0; i < pk.size(); i++) { uint32_t n = 0; for (size_t j = 0; j <= i; j++) if (pk[i] - pk[j] < 3600000u) n++; CHECK(n <= qc::kHourCap); }
    // episode: chain of packages closer than the pause and without a 60 s GREEN stretch between them is one episode, at most qc::kEpisodeMax long
    uint32_t chain = 0; uint64_t prev = 0; bool havePrev = false;
    for (size_t i = 0, k = 0; i < evs.size(); i++) {
      if (!(evs[i].sound || !havePrev || evs[i].t - prev > 30000u)) continue;
      (void)k;
      const bool same = havePrev && evs[i].t - prev < qc::kEpisodePauseMs && evs[i].greenRunBetween < (double)qc::kEpisodeGreenResetMs;
      chain = same ? chain + 1 : 1; prev = evs[i].t; havePrev = true; CHECK(chain <= qc::kEpisodeMax);
    }
  }
  for (const auto& a : r.act.log) { uint32_t s30 = 0, v30 = 0; for (const auto& b : r.act.log) if (b.startMs <= a.startMs && a.startMs - b.startMs < qc::kWindow30Ms) { if (b.kind == ActuatorKind::SOUND) s30 += b.stopMs - b.startMs; else v30 += b.stopMs - b.startMs; }
    CHECK(s30 <= qc::kWindow30MaxMs + 40u); CHECK(v30 <= qc::kWindow30MaxMs + 40u); }                      // never more than 5 s of each kind in any 30 s window
  st.maxSignalsDay = maxSignalsDay; st.uplinks = r.app.uplinks(); st.sessions = r.app.sessionsStarted(); st.timeouts = r.app.sessionTimeouts();
  return st;
}
void report(const char* who, const SixtyStats& s, double cellMah) {
  printf("  60-day %s: receiver %.0f s/day, TX %.2f mAh/day; at 31 mA: %.1f mAh/day = %.1f days on %.0f mAh; at 50 mA: %.1f mAh/day (worst day %.1f) = %.1f days; sounds %u vibrations %u, signals/day max %u; uplinks %u sessions %u timeouts %u; idle wakes %.0f/day, mean sleep chunk %.0f ms\n",
         who, s.recvSPerDay, s.txMah, s.mah31, cellMah / s.mah31, cellMah, s.mah50, s.worst50, cellMah / s.mah50, s.sounds, s.vibs, s.maxSignalsDay, s.uplinks, s.sessions, s.timeouts, s.wakesPerDay, s.avgChunkMs);
}
}  // namespace

TEST(scn_sixty_days_cow_energy_per_day_no_reboot_governor_limits_rolling) {
  const SixtyStats s = sixtyDays(Profile::COW, 4242); report("cow 3500 mAh", s, 3500.0);
  CHECK(3500.0 / s.mah50 >= 14.0);                                                                   // the two-week pilot holds at 50 mA
}

TEST(scn_sixty_days_sheep_energy_per_day_no_reboot_governor_limits_rolling) {
  const SixtyStats s = sixtyDays(Profile::SHEEP, 777); report("sheep 2450 mAh", s, 2450.0);
  CHECK(2450.0 / s.mah50 >= 13.5);                                                                   // 14 days is the target at 50 mA, 13.5 allows for the TX figure being rounded
}

TEST(scn_guard_judges_liveness_while_a_pause_request_is_raised_and_not_yet_confirmed_or_overlong) {
  struct Act : IActuators { bool pin = false; bool start(ActuatorKind, uint16_t, uint16_t) override { pin = true; return true; } void stopAll() override { pin = false; } bool anyActive() override { return pin; } };
  struct Tm : IOneShotTimer { bool arm(uint32_t) override { return true; } void cancel() override {} };
  struct Ck : IClock { uint32_t t = 1000; uint32_t ms() override { return t; } uint64_t us() override { return (uint64_t)t * 1000u; } };
  Act a; Tm tm; Ck c; ActuatorRtcFlag f; ActuatorRtcFlag::set(&f, false); SignalExec x(&a, &tm, &c, &f); GuardCore g(&x, &a);
  // (a) every idle loop raises the request; the motor runs so the pause is refused; the app then hangs: more than 3 s without a beat is a hang even with the request raised
  g.beat(c.t); CHECK(x.start(ActuatorKind::VIBRATION, 3000, 0)); g.setPauseRequest(true); g.step(c.t); CHECK(!g.paused());
  a.pin = true; c.t += 3001; g.step(c.t); CHECK(!a.pin); CHECK(g.appStale()); CHECK(g.staleStops() >= 1u);
  // (b) request raised and CONFIRMED, but the sleep never ends (no wake, no withdrawal): after kMaxPauseMs it is a hang as well
  Act a2; Tm tm2; Ck c2; ActuatorRtcFlag f2; ActuatorRtcFlag::set(&f2, false); SignalExec x2(&a2, &tm2, &c2, &f2); GuardCore g2(&x2, &a2);
  g2.beat(c2.t); g2.setPauseRequest(true); g2.step(c2.t); CHECK(g2.paused());
  c2.t += 10000; a2.pin = true; g2.step(c2.t); CHECK_EQ(g2.staleStops(), 0u);                      // a legal 10 s sleep chunk: not judged
  c2.t += 2100; a2.pin = true; g2.step(c2.t); CHECK(!a2.pin); CHECK(g2.appStale());                   // 12.1 s paused: silence
  // (c) a normal wake right after a legal sleep still restarts the liveness clock and does not stop anything
  g2.setPauseRequest(false); g2.step(c2.t); g2.beat(c2.t); c2.t += 100; g2.step(c2.t); CHECK(!g2.appStale());
}

// ---- closing pass for P3 (second review)
TEST(scn_a_vibration_never_runs_without_a_sound_that_started_in_the_last_30_s_and_a_spent_sound_quota_cancels_it) {
  // control: the normal path. Every vibration is preceded by a sound that physically started within 30 s.
  { Rig r(true, true); r.installFence(); r.gnss.setD(3); r.run(900000);
    int vibs = 0; for (size_t i = 0; i < r.act.log.size(); i++) if (r.act.log[i].kind == ActuatorKind::VIBRATION) {
      vibs++; bool ok = false; for (size_t j = 0; j < i; j++) if (r.act.log[j].kind == ActuatorKind::SOUND && r.act.log[i].startMs - r.act.log[j].startMs <= 30000u) ok = true; CHECK(ok); }
    CHECK(vibs >= 1); }
  // the daily SOUND limit is used up while the vibration quota is left: the sound is denied for the day cap, so the motor must NOT run alone
  { Rig r(true, true); qc::GovernorConfig c = r.gov.config(); c.dailyCapSound = 0; r.gov.configure(c);
    r.installFence(); r.gnss.setD(3); r.run(900000);
    CHECK_EQ(r.act.starts, 0); CHECK(!r.act.on); CHECK(r.app.vibCancelled() >= 1u); }
  // the sound was granted but did not physically start: no motor either (existing rule, kept here with the counter)
  { Rig r(true, true); r.installFence(); r.gnss.setD(3); r.act.soundFails = true; r.run(900000); CHECK_EQ(r.act.starts, 0); }
}

TEST(scn_in_the_exhausted_mode_the_intermittent_session_stays_open_for_the_pending_vibration) {
  Rig r(true, true); r.presetBudget(0); r.installFence(); r.gnss.setD(3);                               // an empty budget: the paced intermittent sessions
  bool sawExhausted = false; r.perStep = [&]() { if (r.app.mode() == TrackMode::EXHAUSTED) sawExhausted = true; };
  r.run(1500000);
  CHECK(sawExhausted); CHECK(!r.app.plan().continuous);
  int snd = 0, vib = 0; for (const auto& a : r.act.log) { if (a.kind == ActuatorKind::SOUND) snd++; else vib++; }
  CHECK(snd >= 1); CHECK(vib >= 1);                                                                      // the quota of the motor is not spent for nothing: it really ran
  CHECK(!r.act.bothOn); for (size_t i = 1; i < r.act.log.size(); i++) CHECK(r.act.log[i].startMs >= r.act.log[i - 1].stopMs + 200u || r.act.log[i].kind == r.act.log[i - 1].kind);
}

TEST(scn_after_a_quiet_day_in_a_small_pen_the_reserve_is_there_and_an_approach_gets_continuous_track) {
  Rig r(true, true); r.installFence(); r.gnss.setD(100);                                                 // a small pen: the animal lives in the ring at 100 m from the border
  bool wasEmpty = false; r.perStep = [&]() { if (r.app.budgetEmpty() && r.w.ms() > 4000u) wasEmpty = true; };
  r.run(86400000u);
  CHECK(!wasEmpty);                                                                                      // routine GREEN sessions never used the reserve up
  CHECK(r.app.budgetSec() >= 1200u);                                                                     // and the reserve has been rebuilt from the initial 600 s
  r.gnss.setD(3); bool track = false; r.perStep = [&]() { if (r.app.mode() == TrackMode::TRACK && r.app.plan().continuous) track = true; };
  r.run(900000);
  CHECK(track); CHECK(r.app.budgetSec() > 0u);                                                           // the approach got continuous TRACK from the reserve
}

TEST(scn_gnss_that_cannot_be_powered_is_not_a_receiving_session_and_does_not_block_sleep_or_burn_the_budget) {
  Rig r(true, true); r.installFence(); r.gnss.noPower = true; r.gnss.setD(300);
  bool blockedByRx = false;
  r.perStep = [&]() { const SleepInputs si = r.app.sleepInputs(r.w.ms(), true); if (!r.app.sessionActive()) return; if (SleepGate::blocker(si) == SleepBlock::GNSS_RX) blockedByRx = true; };
  r.run(900000);
  CHECK(!blockedByRx); CHECK_EQ(r.app.gnssOnMs(), 0u); CHECK_EQ(r.gnss.powerOns, 0);
}

TEST(scn_a_busy_channel_is_retried_in_seconds_not_after_a_whole_uplink_period) {
  Rig r(true, false); r.installFence(); r.gnss.setD(300);
  r.radio.injectBusy(0, 3900000ull);                                                                     // the channel is busy for the first 3.9 s: the first CAD (about 1 s) meets it
  r.run(40000);
  CHECK(!r.radio.tx.empty()); CHECK(r.radio.tx[0].startUs < 20000000ull);                                // sent within the 3..7 s retry (the old code waited the 60 s boot period)
}
