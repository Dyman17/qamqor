// P3 collar application on virtual time (rig: tests/collar_rig.h). Host-tested only; nothing here ran on a board.
#include "collar_rig.h"

TEST(app_first_session_reads_the_battery_before_gnss_power_and_deep_period_follows) {
  Rig r(true, true); r.installFence(); r.gnss.setD(300);
  r.run(100000);
  size_t ib = 0, ig = 0; for (size_t i = 0; i < r.ev.size(); i++) { if (r.ev[i] == "batt" && !ib) ib = i + 1; if (r.ev[i] == "gnss_on" && !ig) ig = i + 1; }
  CHECK(ib && ig && ib < ig);                                                   // rule 8
  CHECK(!r.app.sessionActive()); CHECK(!r.gnss.on); CHECK(r.app.mode() == TrackMode::DEEP); CHECK_EQ(r.app.plan().epochs, 1);
  CHECK(r.app.samples() >= 1);
  r.run(1300000);
  CHECK(r.gnss.onAt.size() >= 3);
  for (size_t i = 1; i < r.gnss.onAt.size(); i++) CHECK_EQ(r.gnss.onAt[i] - r.gnss.onAt[i - 1], 600000);   // start to start, exactly
}

TEST(app_approach_sessions_use_the_distance_period_and_three_epochs_and_a_still_animal_doubles_it) {
  Rig r(true, true); r.presetBudget(1800); r.installFence(); r.gnss.setD(100);   // a full reserve: above the 1200 s reserve line the distance formula applies as is
  r.run(900000);
  CHECK(r.app.mode() == TrackMode::APPROACH); CHECK_EQ(r.app.plan().epochs, 3); CHECK(r.app.stationary());
  CHECK(r.gnss.onAt.size() >= 5);
  CHECK_EQ(r.gnss.onAt[2] - r.gnss.onAt[1], 60000);                                    // the first sessions: the distance formula (100 m -> 60 s)
  CHECK_EQ(r.gnss.onAt[r.gnss.onAt.size() - 1] - r.gnss.onAt[r.gnss.onAt.size() - 2], 120000);   // GREEN and not moving: doubled (up to 240 s)
  CHECK_EQ(r.act.starts, 0);
  // a MOVING animal (15 m between sessions, more than the accuracy) keeps the formula period
  Rig m(true, true); m.presetBudget(1800); m.installFence(); m.gnss.setD(100);
  m.mover = [&](uint32_t) { m.gnss.setD(100.0 + 20.0 * (double)(m.app.sessionsStarted() % 2)); };   // every session sees the animal 20 m further / nearer
  m.run(900000);
  CHECK(!m.app.stationary()); const size_t n = m.gnss.onAt.size(); CHECK(n >= 8);
  for (size_t i = 3; i < n; i++) { const uint32_t d = m.gnss.onAt[i] - m.gnss.onAt[i - 1]; CHECK(d >= 55000 && d <= 86000); }   // 100 m -> 60 s, 120 m -> 80 s: never the doubled 120+ s
}

TEST(app_track_is_continuous_charges_every_gnss_second_to_the_budget_and_pushes_samples_every_120s) {
  Rig r(true, true); r.installFence(); r.gnss.setD(25);                                               // 25 m deep: GREEN, but inside the 30 m TRACK distance
  r.run(400000);
  CHECK(r.app.mode() == TrackMode::TRACK); CHECK(r.app.sessionActive()); CHECK_EQ(r.gnss.powerOns, 1); CHECK(r.gnss.on);
  const uint32_t s = r.app.gnssOnMs() / 1000u; CHECK(s >= 395 && s <= 400);                           // powered from the first step: with and without a fix
  CHECK(r.app.budgetSec() <= 600 - 395 + 46);                                                        // started at 600 s, refill 0.1146/s over 400 s
  CHECK(r.app.samples() >= 2 && r.app.samples() <= 4);
  CHECK(r.app.plan().sysState == qc::SysState::TRACK);
}

TEST(app_empty_budget_switches_to_paced_sessions_of_three_epochs_and_flags_protection_weak) {
  Rig r(true, true); r.presetBudget(100); r.installFence(); r.gnss.setD(25);
  r.run(160000);
  CHECK(r.app.mode() == TrackMode::EXHAUSTED); CHECK(r.app.budgetEmpty());                          // 100 s of GNSS: gone at about 112 s
  r.run(1200000);
  CHECK(r.app.mode() == TrackMode::EXHAUSTED || r.app.mode() == TrackMode::APPROACH); CHECK(!r.app.plan().continuous);
  const size_t n = r.gnss.onAt.size(); CHECK(n >= 6);
  for (size_t i = n - 4; i < n; i++) { const uint32_t d = r.gnss.onAt[i] - r.gnss.onAt[i - 1]; CHECK(d >= 190000 && d <= 270000); }   // the pace: session length / 0.1146
  const qc::Telemetry* t = r.queue.peekNewest(); CHECK(t && (t->flags & qc::TF_PROTECTION_WEAK));
  // the receiver really is off between the paced sessions: outside the sessions the GNSS power never stays on for minutes
  uint32_t onMs = r.app.gnssOnMs(); CHECK(onMs < 112000u + 1200000u * 140u / 1000u);                // 100 s + the refill pace (~11.5 % of the time) + the bursts, never continuous
}

TEST(app_no_fence_expired_fence_manual_and_inhibit_never_track_and_use_300s) {
  { Rig r(true, true); r.gnss.setD(40); r.run(700000); CHECK(r.app.mode() == TrackMode::NO_PROTECTION); CHECK(!r.app.plan().continuous); CHECK(r.gnss.powerOns <= 3); CHECK_EQ(r.act.starts, 0);
    const qc::Telemetry* t = r.queue.peekNewest(); CHECK(t && !(t->flags & qc::TF_PROTECTION_WEAK)); }              // no fence is not a weakening
  { Rig r(true, true); r.installFence(5, 2000000000u, qc::POLICY_SIGNALS_ENABLED | qc::POLICY_MANUAL_MODE); r.gnss.setD(40); r.run(700000); CHECK(r.app.mode() == TrackMode::NO_PROTECTION); CHECK_EQ(r.act.starts, 0); }
  { Rig r(true, true); uint32_t u0 = 0; NmeaFixBuilder::daysToUtc(2026, 12, 21, 6, 0, 0, &u0); r.installFence(5, u0 + 200u); r.gnss.setD(25); r.run(100000); CHECK(r.app.mode() == TrackMode::TRACK); r.run(400000);   // utc 06:00 + 200 s
    CHECK(r.app.mode() == TrackMode::NO_PROTECTION); const qc::Telemetry* t = r.queue.peekNewest(); CHECK(t && (t->flags & qc::TF_PROTECTION_WEAK)); }  // expired: weak
}

TEST(app_shadow_with_a_valid_fence_runs_the_live_policy_but_never_drives_an_actuator) {
  Rig sh(false, true), lv(true, true);
  for (Rig* r : {&sh, &lv}) { r->installFence(); r->gnss.setD(15); r->run(200000); }
  CHECK(sh.app.mode() == lv.app.mode()); CHECK(sh.app.mode() == TrackMode::TRACK);                    // the same policy (YELLOW is a non-GREEN zone: TRACK)
  CHECK_EQ(sh.act.starts, 0); CHECK(sh.app.wouldSignals() >= 1); CHECK_EQ(sh.app.signalsStarted(), 0);
  CHECK(lv.act.starts >= 1); CHECK(lv.app.signalsStarted() >= 1);
  const qc::Telemetry* t = sh.queue.peekNewest(); CHECK(t && (t->flags & qc::TF_SIGNALLED));           // shadow "would have signalled" is reported too
}

TEST(app_live_signal_caps_rtc_flag_and_a_200ms_gap_to_the_radio) {
  Rig r(true, false); r.installFence(); r.gnss.setD(15);
  bool flagSeenOn = false; r.perStep = [&]() { if (r.act.on && ActuatorRtcFlag::wasOn(r.flag)) flagSeenOn = true; if (!r.act.on) CHECK(!ActuatorRtcFlag::wasOn(r.flag)); };
  r.run(260000);
  CHECK(r.act.starts >= 1); CHECK(flagSeenOn); CHECK(r.act.maxSound <= 2000 + 20); CHECK(r.act.maxVib <= 3000 + 20); CHECK(!r.act.bothOn);
  for (const auto& a : r.act.log) {
    CHECK(a.stopMs - a.startMs <= (a.kind == ActuatorKind::SOUND ? 2020u : 3020u));
    for (const auto& t : r.radio.tx) { const uint32_t ts = (uint32_t)(t.startUs / 1000u), te = (uint32_t)(t.endUs / 1000u); CHECK(a.stopMs + 200 <= ts || te + 200 <= a.startMs || ts >= a.stopMs + 200); }
  }
  CHECK(r.act.log.size() == (size_t)r.act.starts);
}

TEST(app_orange_zone_sounds_then_vibrates_never_both_at_once) {
  Rig r(true, true); r.installFence(); r.gnss.setD(3);
  r.run(260000);
  bool sawSound = false, sawVib = false; for (const auto& a : r.act.log) { if (a.kind == ActuatorKind::SOUND) sawSound = true; else sawVib = true; }
  CHECK(sawSound && sawVib); CHECK(!r.act.bothOn);
  for (size_t i = 1; i < r.act.log.size(); i++) CHECK(r.act.log[i].startMs >= r.act.log[i - 1].stopMs);
}

TEST(app_a_build_without_verified_pins_never_drives_anything) {
  Rig r(false, true); r.installFence(); r.gnss.setD(3); r.act.okStart = false; r.run(300000);
  CHECK_EQ(r.act.starts, 0); CHECK_EQ(r.app.signalsStarted(), 0); CHECK(r.app.wouldSignals() >= 1);
}

TEST(app_config_clear_mid_signal_stops_the_actuator_in_the_same_step) {
  Rig r(true, true); r.installFence(); r.gnss.setD(15);
  waitOn(r, 400000);
  CHECK(r.act.on); CHECK(r.app.exec().active());
  r.deliver(r.base.clear(9));                                                  // a CLEAR arrives while the sound is on
  CHECK(!r.link.hasConfig()); const int offs = (int)r.act.log.size();
  r.app.step();
  CHECK(!r.act.on); CHECK(!r.app.exec().active()); CHECK(!ActuatorRtcFlag::wasOn(r.flag)); CHECK_EQ((int)r.act.log.size(), offs + 1);
  const int starts = r.act.starts; r.run(120000); CHECK_EQ(r.act.starts, starts);        // no fence: no further signal
}

TEST(app_reboot_mid_signal_leaves_the_flag_and_the_next_boot_counts_an_extra_crash) {
  Rig r(true, true); r.installFence(); r.gnss.setD(15);
  waitOn(r, 400000);
  CHECK(r.act.on); CHECK(ActuatorRtcFlag::wasOn(r.flag));
  // the "reset": RAM objects are rebuilt, RTC_NOINIT keeps the flag and the boot record
  BootLoopRecord rtc = r.rec; ActuatorRtcFlag fl = r.flag; BootLoopGuard g2; g2.onBoot(&rtc, nullptr, ResetKind::CRASH); const uint32_t before = g2.crashTotal();
  CHECK(collarActuatorBootCheck(&fl, false, &g2, &rtc)); CHECK_EQ(g2.crashTotal(), before + 1); CHECK(!ActuatorRtcFlag::wasOn(fl));
  // and a collar that boots with an actuator-on flag but a clean state still starts with every output off
  Rig q(true, true); ActuatorRtcFlag::set(&q.flag, true); q.installFence(); q.run(1000); CHECK(!q.act.on);
}

TEST(app_gnss_loss_in_track_silences_the_pin_within_3s_stays_silent_power_cycles_at_60s_and_keeps_charging_the_budget) {
  Rig r(true, true); r.installFence(); r.gnss.setD(15);
  waitOn(r, 400000);
  CHECK(r.act.on);
  const uint32_t lostAt = r.w.ms(); r.gnss.mute = true; const uint32_t on0 = r.app.gnssOnMs(); const size_t logged = r.act.log.size();
  r.run(5000);
  CHECK(!r.act.on);                                                                       // the PIN is low (not a flag): inhibit after 3 s of silence
  CHECK(r.act.log.size() > logged ? r.act.log.back().stopMs <= lostAt + 3000u + 400u : true);   // and it went low no later than 3 s + one step after the last epoch
  CHECK(r.app.gnssInhibited());
  const int starts = r.act.starts; r.run(30000); CHECK_EQ(r.act.starts, starts);          // no signal while the receiver is silent
  r.run(40000); CHECK_EQ(r.app.gnssPowerCycles(), 1u); CHECK(r.gnss.powerOffs >= 1);     // the 60 s power cycle
  CHECK(r.app.gnssOnMs() >= on0 + 74000u);                                                // 79 s of silence: all of it was charged to the budget
  r.gnss.mute = false; r.run(60000); CHECK(!r.app.gnssInhibited());
}

TEST(app_a_gap_over_3s_makes_the_next_signal_wait_for_three_NEW_epochs) {
  Rig r(true, true); r.installFence(); r.gnss.setD(15);
  waitOn(r, 400000); CHECK(r.act.on);                                                      // YELLOW confirmed, the first sound of the episode
  const uint32_t firstOff = r.act.log.empty() ? r.w.ms() : r.act.log.back().stopMs;
  r.run(4000);                                                                             // sound over; stay inside the episode (the governor allows a next one after 30 s)
  r.run(26000); (void)firstOff;
  r.gnss.mute = true; r.run(6000); const size_t emitted = r.gnss.emitAt.size(); const size_t startsBefore = r.act.log.size();
  r.gnss.mute = false;
  r.run(15000);
  CHECK(r.gnss.emitAt.size() > emitted + 2);
  const uint32_t resumeEpoch = r.gnss.emitAt[emitted];                                      // the first epoch after the gap
  // every actuator start after the gap: not before the THIRD new epoch (resume + 2 s), pin timeline from the fake driver
  for (size_t i = startsBefore; i < r.act.log.size(); i++) CHECK(r.act.log[i].startMs >= resumeEpoch + 2000u);
  if (r.act.on) CHECK(r.act.startMs >= resumeEpoch + 2000u);
}

TEST(app_millis_wrap_and_a_clock_jump_do_not_disturb_sessions_or_the_cap) {
  Rig a(true, true, 1000), b(true, true, 0xFFFFFFFFu - 200000u);
  for (Rig* r : {&a, &b}) { r->installFence(); r->gnss.setD(100); r->run(500000); }
  CHECK_EQ(a.app.sessionsStarted(), b.app.sessionsStarted()); CHECK_EQ(a.gnss.powerOns, b.gnss.powerOns); CHECK_EQ(a.app.samples(), b.app.samples());
  CHECK(b.w.ms() < 400000);                                                    // the clock really wrapped
  // clock jump: 2 h in one go (a long light sleep) charges at most 60 s of GNSS time
  Rig c(true, true); c.installFence(); c.gnss.setD(25); c.run(60000); const uint32_t before = c.app.gnssOnMs();
  c.w.advanceUs(2ull * 3600u * 1000000u); c.run(2000); CHECK(c.app.gnssOnMs() <= before + 62000u + 2000u);
  c.run(60000); CHECK(c.app.sessionActive());
}

TEST(app_after_a_reboot_five_uplinks_at_60s_then_300s_until_the_base_confirms) {
  Rig r(true, false); r.installFence(); r.gnss.setD(300); r.run(1500000);
  std::vector<uint32_t> t; for (const auto& x : r.radio.tx) t.push_back((uint32_t)(x.startUs / 1000u));
  CHECK(t.size() >= 8);
  for (int i = 1; i < 5; i++) { const uint32_t d = t[i] - t[i - 1]; CHECK(d >= 60000 && d <= 66000); }
  for (size_t i = 6; i < t.size(); i++) { const uint32_t d = t[i] - t[i - 1]; CHECK(d >= 300000 && d <= 306000); }
  CHECK(!r.app.baseConfirmed());
  // airtime stayed inside the project cap
  CHECK(r.budget.usedUs(r.w.ms()) <= r.budget.limitUs() + qc::AirtimeBudget::kBootAllowanceUs);
}

TEST(app_a_base_reply_confirms_and_ends_the_boot_cadence) {
  Rig r(true, false); r.installFence(); r.gnss.setD(300);
  r.radio.onTx = [&](const std::vector<uint8_t>&, uint64_t endUs) { uint8_t f[qc::kMaxFrame]; const size_t n = r.base.send(r.base.command(r.base.seq + 10u, 600), f, sizeof f); r.radio.scheduleDownlink(endUs + 400000u, f, n); };
  r.run(200000);
  CHECK(r.app.baseConfirmed()); CHECK(r.link.lastCmdSeq() != 0);
}

TEST(app_signalled_flag_rides_the_samples_until_the_base_answers_and_low_battery_and_temperature_are_reported) {
  Rig r(true, true); r.installFence(); r.gnss.setD(15); r.run(220000);
  CHECK(r.app.signalPending());
  const qc::Telemetry* t = r.queue.peekNewest(); CHECK(t && (t->flags & qc::TF_SIGNALLED));
  r.gnss.setD(300);
  // temperature outside the window: weak, and no further signal while it lasts
  Rig q(true, true); q.installFence(); q.gnss.setD(15); q.temp.c = 60.0f; q.run(260000);
  CHECK_EQ(q.act.starts, 0); const qc::Telemetry* u = q.queue.peekNewest(); CHECK(u && (u->flags & qc::TF_PROTECTION_WEAK));
  // LOW battery: no TRACK, period 120 s, LOW flag; CRITICAL: no GNSS at all, a beacon every 15 min
  Rig l(true, true); l.installFence(); l.gnss.setD(40); l.batt.mv = 3400; l.run(400000);
  CHECK(l.app.mode() == TrackMode::LOW_POWER); CHECK(!l.app.plan().continuous); const qc::Telemetry* v = l.queue.peekNewest(); CHECK(v && (v->flags & qc::TF_LOW_BATT) && (v->flags & qc::TF_PROTECTION_WEAK));
  Rig c(true, true); c.installFence(); c.gnss.setD(40); c.batt.mv = 3200; c.run(2000000);
  CHECK(c.app.mode() == TrackMode::CRITICAL); CHECK_EQ(c.gnss.powerOns, 0); CHECK_EQ(c.act.starts, 0); CHECK(c.app.samples() >= 2 && c.app.samples() <= 3);
}

TEST(app_the_first_battery_reading_waits_200ms_after_tx_and_actuators) {
  Rig r(true, true); r.installFence(); r.gnss.setD(15); r.run(300000);
  for (uint32_t b : r.batt.at) {
    for (const auto& x : r.radio.tx) { const uint32_t ts = (uint32_t)(x.startUs / 1000u), te = (uint32_t)(x.endUs / 1000u); CHECK(b <= ts || b >= te + 200); }
    for (const auto& a : r.act.log) CHECK(b <= a.startMs || b >= a.stopMs + 200);
  }
}

TEST(app_supervised_tx_scope_is_tx_start_to_the_end_of_rx1_and_not_the_lbt_backoff) {
  Rig r(true, false); r.installFence(); r.gnss.setD(300);
  r.radio.busyFailMs = 50;
  struct Obs { std::vector<std::pair<char, uint32_t>> v; } o;
  r.perStep = [&]() { SupState s = r.app.supState(r.w.ms()); if (s.txActive) o.v.push_back({'T', r.w.ms()}); };
  r.run(200000);                                                                // the step runs outside the blocking window: txActive is false there
  CHECK(o.v.empty());
  // channel busy for 5 s around the first uplink: the 3..7 s back-off is outside the supervised scope
  Rig q(true, false); q.installFence(); q.gnss.setD(300); q.radio.injectBusy(1000000ull * 55, 1000000ull * 62);
  q.run(200000); CHECK(q.radio.tx.size() >= 2); CHECK(!q.app.supState(q.w.ms()).txActive);
}

TEST(governor_green_points_across_a_gap_count_toward_the_60s_rearm) {
  FakeNvsBackend be; NvsStore s(&be); { qc::Governor t; t.init(&s, 0, 0); t.clearFaultAndResetCounters(); }
  qc::Governor g; CHECK(g.init(&s, 1, 0)); qc::GovernorConfig cfg; cfg.signalsEnabled = true; g.configure(cfg);
  uint32_t now = 70000, utc = 1800000000u;
  auto in = [&](qc::Zone z) { qc::GovInputs i; i.nowMs = now; i.timeValid = true; i.utcSec = utc; i.state = qc::SysState::TRACK; i.fixPassedFilters = true; i.fenceOk = true; i.signalEligible = true; i.signalsInhibited = false;
    i.battery = qc::BatteryLevel::OK; i.tempOk = true; i.radioTx = false; i.safeFlag = false; i.zone = z; i.rawZone = z; i.confirmations = 3; i.distM = 10; i.hdop = 1.f; i.sats = 9; return i; };
  int granted = 0;
  for (int k = 0; k < 4; k++) { qc::SignalRequest rq; rq.sound = true; if (g.decide(in(qc::Zone::YELLOW), rq).sound) granted++; now += 31000; utc += 31; }
  CHECK_EQ(granted, 3);                                                             // the episode is exhausted
  { qc::SignalRequest rq; rq.sound = true; CHECK(!g.decide(in(qc::Zone::YELLOW), rq).sound); }
  // GREEN at t, then NO observation at all (an intermittent session gap), then GREEN again 61 s later: that is the re-arm
  now += 601000; utc += 601;                                                        // the 10 min pause since the last signal has passed
  { qc::SignalRequest none; g.decide(in(qc::Zone::GREEN), none); }
  now += 61000; utc += 61; { qc::SignalRequest none; g.decide(in(qc::Zone::GREEN), none); }
  now += 5000; utc += 5;
  { qc::SignalRequest rq; rq.sound = true; CHECK(g.decide(in(qc::Zone::YELLOW), rq).sound); }
}

TEST(sleep_inputs_name_the_exact_blocker_in_every_state) {
  Rig r(true, true); r.installFence(); r.gnss.setD(300);
  // wait for a quiet idle moment: no session, nothing pending, the radio tail is over
  bool quiet = false;
  for (int i = 0; i < 4000 && !quiet; i++) { r.run(250); SleepInputs q = r.app.sleepInputs(r.w.ms(), true); quiet = !r.app.sessionActive() && !r.app.persistPending() && q.msSinceRadioEnd >= kRadioTailMs && q.msToNextEvent >= kMinSleepMs; }
  CHECK(quiet);
  SleepInputs si = r.app.sleepInputs(r.w.ms(), false);
  CHECK(SleepGate::blocker(si) == SleepBlock::GUARD_NOT_PAUSED);                          // exactly this one: everything else is quiet
  si = r.app.sleepInputs(r.w.ms(), true); CHECK(SleepGate::maySleep(si));                 // the guard confirmed its pause: sleep is allowed
  CHECK(si.msToNextEvent <= kCollarMaxWakeMs);                                            // and the chunk is the time to the next event, capped at 10 s
  // the chunk is as long as the next deadline allows: the next session is 600 s after the last start, so the chunk is the 10 s cap, not 250 ms
  CHECK(si.msToNextEvent >= 1000);
  // a GNSS session: the UART is receiving, no light sleep whatever the guard says
  Rig g(true, true); g.installFence(); g.gnss.setD(300);
  bool inSession = false; for (int i = 0; i < 4000 && !inSession; i++) { g.run(50); inSession = g.app.sessionActive(); }
  CHECK(inSession); si = g.app.sleepInputs(g.w.ms(), true); CHECK(SleepGate::blocker(si) == SleepBlock::GNSS_RX);
  // an actuator: the flash may not be written either
  Rig a(true, true); a.installFence(); a.gnss.setD(15); waitOn(a, 400000);
  CHECK(a.act.on); si = a.app.sleepInputs(a.w.ms(), true); CHECK(si.actuatorActive); CHECK(SleepGate::blocker(si) == SleepBlock::ACTUATOR); CHECK(!a.app.flashWriteAllowed());
}

TEST(app_randomised_run_judged_by_the_outside_world_not_by_the_apps_own_getters) {
  uint32_t totalStarts = 0;
  for (uint64_t seed = 1; seed <= 6; seed++) {
    Rig r(true, seed % 2 == 0, 1000, seed); r.installFence(); Rng rnd(seed * 7919u);
    // ---- the world's truth, kept by the test itself ----
    double d = 20; bool fence = true; bool mute = false; float tempC = 25.0f; uint16_t mv = 3900;
    int64_t badTempSince = -1, badBattSince = -1, muteSince = -1; std::vector<std::pair<uint32_t, double>> hist;   // (ms, true distance)
    uint32_t violations = 0, starts = 0;
    r.act.onStart = [&]() {   // the instant a pin goes high
      starts++;
      const int64_t now = r.w.ms(); bool bad = false;
      if (!fence) bad = true;                                                                         // the farm cleared the fence
      double mn = 1e9; for (auto& h : hist) if ((int64_t)h.first >= now - 6000) mn = h.second < mn ? h.second : mn;
      if (mn > 20.5) bad = true;                                                                      // the animal was GREEN for the last 6 s: nothing to signal
      if (badTempSince >= 0 && now - badTempSince >= 12000) bad = true;                              // the chip has been out of the window for 12 s
      if (badBattSince >= 0 && now - badBattSince >= 65000) bad = true;                               // LOW battery for more than a reading period
      if (muteSince >= 0 && now - muteSince >= 3600) bad = true;                                      // no GNSS for more than the 3 s allowance
      if (bad) violations++;
    };
    uint32_t nextEvent = 0;
    r.mover = [&](uint32_t t) {
      if (t >= nextEvent) {
        nextEvent = t + 1000 + rnd.below(40000);
        switch (rnd.below(8)) {
          case 0: mute = !mute; r.gnss.mute = mute; muteSince = mute ? (int64_t)r.w.ms() : -1; break;
          case 1: tempC = rnd.chance(30) ? 70.0f : 25.0f; r.temp.c = tempC; break;
          case 2: mv = (uint16_t)(rnd.chance(30) ? 3300 + rnd.below(150) : 3900); r.batt.mv = mv; break;
          case 3: if (rnd.chance(15)) { r.deliver(r.base.clear(100 + t / 1000)); fence = false; } break;
          default: break;
        }
        const bool tb = !(tempC >= -10.0f && tempC <= 50.0f); if (tb && badTempSince < 0) badTempSince = r.w.ms(); if (!tb) badTempSince = -1;
        const bool bb = mv < 3500; if (bb && badBattSince < 0) badBattSince = r.w.ms(); if (!bb) badBattSince = -1;
      }
      if (rnd.chance(5)) { const double step = (rnd.below(7) - 3.0); d += step; if (d < 2) d = 2; if (d > 40) d = 40; r.gnss.setD(d); }
      hist.push_back({r.w.ms(), d}); if (hist.size() > 400) hist.erase(hist.begin(), hist.begin() + 200);
      if (!fence && rnd.chance(2)) { r.installFence(200 + t / 1000); fence = true; }
    };
    r.run(3000000);
    totalStarts += starts; CHECK_EQ(violations, 0u); CHECK(r.act.maxSound <= 2020 && r.act.maxVib <= 3020); CHECK(!r.act.bothOn);
    for (const auto& a : r.act.log) for (const auto& x : r.radio.tx) { const uint32_t ts = (uint32_t)(x.startUs / 1000u), te = (uint32_t)(x.endUs / 1000u); CHECK(a.stopMs + 200 <= ts || te + 200 <= a.startMs || ts >= a.stopMs + 200); }
    CHECK(r.act.log.size() + (r.act.on ? 1u : 0u) == (size_t)r.act.starts);
    printf("  [seed %llu] actuator starts %u, sessions %u, uplinks %u\n", (unsigned long long)seed, starts, r.app.sessionsStarted(), r.app.uplinks());
  }
  CHECK(totalStarts > 5);
}
