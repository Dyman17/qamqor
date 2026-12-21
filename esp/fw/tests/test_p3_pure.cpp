// Pure P3 modules (host-tested only): nmea_fix, utc_clock, battery_policy, supervisor, boot_loop_guard, sleep_gate.
#include "test_util.h"
#include "app/nmea_fix.h"
#include "app/utc_clock.h"
#include "app/battery_policy.h"
#include "app/supervisor.h"
#include "app/boot_loop_guard.h"
#include "app/sleep_gate.h"
#include "app/nvs_store.h"
#include "fakes/fake_nvs_backend.h"
#include "qc_governor.h"
using namespace qcfw;

namespace {
std::string withSum(const std::string& body) {   // body without '$' and '*'
  uint8_t x = 0; for (char c : body) x ^= (uint8_t)c;
  char t[8]; snprintf(t, sizeof t, "*%02X\r\n", x); return "$" + body + t;
}
void feedStr(NmeaFixBuilder& b, const std::string& s, uint32_t now) { b.feed((const uint8_t*)s.data(), s.size(), now); }
std::string gga(const char* time, int quality = 1, const char* lat = "5110.12345,N", const char* lon = "07127.50000,E", const char* hdop = "1.20") {
  return withSum(std::string("GNGGA,") + time + "," + lat + "," + lon + "," + std::to_string(quality) + ",09," + hdop + ",100.0,M,0.0,M,,");
}
std::string rmc(const char* time, char status = 'A', const char* date = "150626") {
  return withSum(std::string("GNRMC,") + time + "," + status + ",5110.12345,N,07127.50000,E,5.40,90.0," + date + ",,,A");
}
// time field of second n of 2026-06-15 12:35:xx
std::string tf(int sec) { char t[16]; snprintf(t, sizeof t, "1235%02d.00", sec); return t; }
}

TEST(nmea_checksum_and_parsing_of_a_good_epoch_in_both_orders) {
  CHECK(NmeaFixBuilder::checksumOk("$GPGLL,4916.45,N,12311.12,W,225444,A*31", 39));   // textbook sentence
  for (int order = 0; order < 2; order++) {
    NmeaFixBuilder b; NmeaEpoch e;
    if (order == 0) { feedStr(b, rmc("123519.00"), 1000); CHECK(!b.poll(&e, 1000)); feedStr(b, gga("123519.00"), 1010); }
    else { feedStr(b, gga("123519.00"), 1000); CHECK(!b.poll(&e, 1000)); feedStr(b, rmc("123519.00"), 1010); }
    CHECK(b.poll(&e, 1010)); CHECK(!b.poll(&e, 1010));                                  // closed by the second of the pair, exactly once
    CHECK(e.fix.valid); CHECK_EQ(e.fix.latE7, 511687242); CHECK_EQ(e.fix.lonE7, 714583333);
    CHECK_EQ(e.fix.sats, 9); CHECK_NEAR(e.fix.hdop, 1.2, 1e-4); CHECK_NEAR(e.fix.accuracyM, 6.0, 1e-3); CHECK_NEAR(e.fix.speedKmh, 5.4 * 1.852, 1e-2);
    CHECK(e.utcValid); CHECK_EQ(e.utcSec, 1781526919u);                                // 2026-06-15 12:35:19 UTC
  }
}

TEST(nmea_epoch_closes_on_time_change_and_on_timeout_without_utc) {
  NmeaFixBuilder b; NmeaEpoch e;
  feedStr(b, gga("123519.00"), 1000); CHECK(!b.poll(&e, 1100));                         // waiting for the RMC
  feedStr(b, gga("123520.00"), 2000);                                                   // new time: the first epoch closes (GGA only)
  CHECK(b.poll(&e, 2000)); CHECK(e.fix.valid); CHECK(!e.utcValid); CHECK_EQ(e.fix.fixMs, 1000);
  CHECK(!b.poll(&e, 2100)); CHECK(b.poll(&e, 2000 + NmeaFixBuilder::kCloseAfterMs)); CHECK(e.fix.valid && !e.utcValid);   // timeout closes the second one
  NmeaFixBuilder c; feedStr(c, rmc("123519.00"), 1); CHECK(!c.poll(&e, 5000));          // an RMC alone is never a fix
  feedStr(c, rmc("123520.00"), 2); CHECK(!c.poll(&e, 5000));
}

TEST(nmea_rejects_bad_checksum_overlong_and_noise) {
  NmeaFixBuilder b; NmeaEpoch e;
  std::string g = gga("123519.00"); g[g.size() - 4] = g[g.size() - 4] == '0' ? '1' : '0';   // break the checksum digit
  feedStr(b, g, 1); CHECK(!b.poll(&e, 9999)); CHECK_EQ(b.badChecksum(), 1);
  feedStr(b, "$GNGGA,1,2,3\r\n", 2); CHECK(!b.poll(&e, 9999));                            // no checksum at all
  feedStr(b, "garbage\x01\x02 more garbage\r\n", 3); CHECK(!b.poll(&e, 9999));
  std::string longLine = "$" + std::string(300, 'A') + "*00\r\n"; feedStr(b, longLine, 4); CHECK_EQ(b.overlong(), 1);
  feedStr(b, gga("123519.00"), 5); CHECK(b.poll(&e, 5 + NmeaFixBuilder::kCloseAfterMs));   // recovers after the noise
}

TEST(nmea_gga_quality_accepts_only_1_2_4_5) {
  const int want[] = {0, 1, 1, 0, 1, 1, 0, 0, 0};          // quality 0..8
  for (int q = 0; q <= 8; q++) {
    NmeaFixBuilder b; NmeaEpoch e; feedStr(b, gga("123519.00", q), 1); feedStr(b, rmc("123519.00"), 2);
    CHECK(b.poll(&e, 2)); CHECK_EQ((int)e.fix.valid, want[q]); CHECK_EQ((int)e.utcValid, want[q]);
    if (!want[q]) CHECK_EQ(e.fix.latE7, 0);                                              // no coordinates are passed on from a rejected fix
  }
}

TEST(nmea_never_invents_a_fix) {
  NmeaEpoch e;
  { NmeaFixBuilder b; feedStr(b, withSum("GNGGA,123519.00,,,,,0,00,99.99,,M,,M,,"), 1); feedStr(b, gga("123520.00"), 2); CHECK(b.poll(&e, 2)); CHECK(!e.fix.valid); }
  { NmeaFixBuilder c; feedStr(c, withSum("GNGSA,A,1,,,,,,,,,,,,,99.99,99.99,99.99"), 100); feedStr(c, gga("123519.00"), 101); feedStr(c, rmc("123519.00"), 102);
    CHECK(c.poll(&e, 102)); CHECK(!e.fix.valid); CHECK(!e.utcValid); }                    // GSA says no fix
  { NmeaFixBuilder d; feedStr(d, gga("123519.00", 1, "9110.00000,N"), 1); feedStr(d, rmc("123519.00"), 2); CHECK(d.poll(&e, 2)); CHECK(!e.fix.valid); }   // latitude 91
  { NmeaFixBuilder f; feedStr(f, gga("123519.00", 1, "5110.12345,N", "07127.50000,E", "0.00"), 1); feedStr(f, rmc("123519.00"), 2); CHECK(f.poll(&e, 2)); CHECK(!e.fix.valid); }  // hdop 0
  { NmeaFixBuilder f; feedStr(f, gga("123519.00", 1, "5110.12345,E"), 1); feedStr(f, rmc("123519.00"), 2); CHECK(f.poll(&e, 2)); CHECK(!e.fix.valid); }   // latitude with an E hemisphere
  { NmeaFixBuilder f; feedStr(f, gga("123519.00", 1, "5110.12345,N", "07127.50000,N"), 1); feedStr(f, rmc("123519.00"), 2); CHECK(f.poll(&e, 2)); CHECK(!e.fix.valid); }  // longitude with an N hemisphere
}

TEST(nmea_rmc_void_invalidates_the_epoch_fix_in_both_orders) {
  for (int order = 0; order < 2; order++) {
    NmeaFixBuilder b; NmeaEpoch e;
    if (order == 0) { feedStr(b, rmc("123519.00", 'V'), 1); feedStr(b, gga("123519.00"), 2); }
    else { feedStr(b, gga("123519.00"), 1); feedStr(b, rmc("123519.00", 'V'), 2); }
    CHECK(b.poll(&e, 2)); CHECK(!e.fix.valid); CHECK(!e.utcValid);
  }
}

TEST(nmea_stuck_epoch_is_dropped_but_faster_than_1hz_is_not) {
  NmeaFixBuilder b; NmeaEpoch e;
  feedStr(b, rmc("123519.00"), 1000); feedStr(b, gga("123519.00"), 1010); CHECK(b.poll(&e, 1010));
  feedStr(b, gga("123519.00"), 2010); feedStr(b, gga("123520.00"), 2020);               // the same time again, then a new one
  CHECK(!b.poll(&e, 2020)); CHECK_EQ(b.stuck(), 1); CHECK(b.poll(&e, 2020 + NmeaFixBuilder::kCloseAfterMs)); CHECK(e.fix.valid);                  // the repeated epoch was dropped, the new one reported
  NmeaFixBuilder f; int got = 0;                                                         // 5 Hz: five epochs inside one second
  for (int i = 0; i < 5; i++) { char t[16]; snprintf(t, sizeof t, "123519.%02d", i * 20); feedStr(f, gga(t), 100u + (uint32_t)i); feedStr(f, rmc(t), 100u + (uint32_t)i); if (f.poll(&e, 100u + (uint32_t)i)) got++; }
  CHECK_EQ(got, 5); CHECK_EQ(f.stuck(), 0);
}

TEST(nmea_utc_jump_filter_never_latches) {
  NmeaEpoch e; NmeaFixBuilder b; uint32_t t = 0;
  auto epoch = [&](const std::string& time, char st, const char* date) { feedStr(b, gga(time.c_str()), t); feedStr(b, rmc(time.c_str(), st, date), t); t += 1000; return b.poll(&e, t); };
  for (int i = 0; i < 5; i++) { CHECK(epoch(tf(i), 'A', "150626")); CHECK(e.utcValid); }
  // an RMC V with the GPS epoch date 060180 does not poison the base: the next normal epochs are valid at once
  CHECK(epoch(tf(5), 'V', "060180")); CHECK(!e.utcValid && !e.fix.valid);
  CHECK(epoch(tf(6), 'A', "150626")); CHECK(e.utcValid); CHECK_EQ(e.utcSec, 1781526919u - 19u + 6u);
  // an ACTIVE epoch with a garbage date is suspicious and dropped, then normal epochs recover immediately
  CHECK(epoch(tf(7), 'A', "060180")); CHECK(!e.utcValid && !e.fix.valid);
  CHECK(epoch(tf(8), 'A', "150626")); CHECK(e.utcValid);
  // a gap of more than a day (receiver was off): three consistent epochs make the new base
  NmeaFixBuilder c; uint32_t t2 = 0;
  auto ep2 = [&](const std::string& time, const char* date) { feedStr(c, gga(time.c_str()), t2); feedStr(c, rmc(time.c_str(), 'A', date), t2); t2 += 1000; return c.poll(&e, t2); };
  CHECK(ep2("123500.00", "150626")); CHECK(e.utcValid);
  for (int i = 1; i <= 2; i++) { CHECK(ep2(tf(i), "170626")); CHECK(!e.utcValid); CHECK(!e.fix.valid); }   // 1st and 2nd epoch after the jump: not trusted
  CHECK(ep2(tf(3), "170626")); CHECK(e.utcValid); CHECK_EQ(e.utcSec, 1781526919u - 19u + 3u + 2u * 86400u);   // the 3rd consistent one rebases
  CHECK(ep2(tf(4), "170626")); CHECK(e.utcValid);
  CHECK(c.utcJumps() >= 2);
}

TEST(nmea_hemisphere_parsing_and_fuzz_keeps_invariants) {
  int32_t v;
  CHECK(NmeaFixBuilder::parseLatLonE7("5110.12345", 'S', false, &v)); CHECK_EQ(v, -511687242);
  CHECK(NmeaFixBuilder::parseLatLonE7("07127.50000", 'W', true, &v)); CHECK_EQ(v, -714583333);
  CHECK(!NmeaFixBuilder::parseLatLonE7("5160.00000", 'N', false, &v)); CHECK(!NmeaFixBuilder::parseLatLonE7("18100.0", 'E', true, &v)); CHECK(!NmeaFixBuilder::parseLatLonE7("5110.1", 'X', false, &v));
  CHECK(!NmeaFixBuilder::parseLatLonE7("5110.12345", 'E', false, &v)); CHECK(!NmeaFixBuilder::parseLatLonE7("5110.12345", 'W', false, &v));
  CHECK(!NmeaFixBuilder::parseLatLonE7("07127.50000", 'N', true, &v)); CHECK(!NmeaFixBuilder::parseLatLonE7("07127.50000", 'S', true, &v));
  // fuzz: corrupt bytes of valid sentences; every epoch that comes out must satisfy the invariants
  Rng rng(7); NmeaFixBuilder b; NmeaEpoch e; int epochs = 0, valid = 0;
  for (int i = 0; i < 20000; i++) {
    char t[16]; snprintf(t, sizeof t, "1235%02d.%02d", (i / 5) % 60, (i % 5) * 20);
    std::string s = gga(t) + rmc(t);
    if (rng.chance(70)) for (int k = 0, n = 1 + (int)rng.below(4); k < n; k++) s[rng.below((uint32_t)s.size())] = (char)rng.below(256);
    feedStr(b, s, (uint32_t)i * 200u);
    while (b.poll(&e, (uint32_t)i * 200u + 1000u)) {
      epochs++;
      if (e.fix.valid) {
        valid++;
        CHECK(e.fix.latE7 >= -900000000 && e.fix.latE7 <= 900000000); CHECK(e.fix.lonE7 >= -1800000000 && e.fix.lonE7 <= 1800000000);
        CHECK(e.fix.hdop > 0.0f); CHECK(e.fix.accuracyM > 0.0f);
      } else { CHECK(!e.utcValid); CHECK_EQ(e.fix.latE7, 0); CHECK_EQ(e.fix.lonE7, 0); }
      if (e.utcValid) CHECK(e.fix.valid);
    }
  }
  CHECK(epochs > 100); CHECK(valid > 0); CHECK(b.badChecksum() > 0);
}

TEST(utc_clock_window_rollover_holdover_and_jumps) {
  const uint32_t build = 1781000000u;   // 2026-06
  UtcClock c(build);
  CHECK(!c.timeValid(0)); CHECK_EQ(c.utcSec(0), 0);
  CHECK(!c.setFromGnss(build - 10, 0)); CHECK_EQ(c.rejected(), 1);   // before build; +1024 weeks (about 19.6 y) is outside the 10 y window
  UtcClock d(build);
  CHECK(!d.setFromGnss(build + UtcClock::kWindowSec + 10, 0));        // too far in the future
  CHECK(d.setFromGnss(build + 100, 5000)); CHECK(d.timeValid(5000)); CHECK_EQ(d.utcSec(5000 + 2500), build + 102);
  CHECK(!d.timeValid(5000 + UtcClock::kHoldoverMs + 1)); CHECK_EQ(d.utcSec(5000 + UtcClock::kHoldoverMs + 1), 0);
  UtcClock r(build);
  CHECK(r.setFromGnss(build + 500 - UtcClock::kRolloverSec, 0)); CHECK(r.rolloverCorrected()); CHECK_EQ(r.utcSec(0), build + 500);
  UtcClock r4(build);   // would need 4 rollovers: refused (the comment and the code agree on 3)
  CHECK(!r4.setFromGnss(build + 500 - 4 * UtcClock::kRolloverSec, 0));
  UtcClock j(build); CHECK(j.setFromGnss(build + 1000, 0)); CHECK(!j.setFromGnss(build + 1000 + 3 * 86400, 1000)); CHECK_EQ(j.utcSec(1000), build + 1001);
  CHECK(j.setFromGnss(build + 1002, 1000));                                           // small correction accepted
  UtcClock w(build); CHECK(w.setFromGnss(build, 0xFFFFFF00u)); CHECK_EQ(w.utcSec(0x400u), build + 1);  // millis wrap
  UtcClock z(0); CHECK(!z.setFromGnss(1781000000u, 0));                               // unknown build time: nothing is trusted
}

TEST(utc_clock_tick_drops_the_time_so_the_millis_wrap_cannot_revive_it) {
  const uint32_t build = 1781000000u, t0 = 0xF0000000u;
  UtcClock c(build); CHECK(c.setFromGnss(build + 10, t0));
  uint32_t now = t0;
  for (int h = 0; h < 25; h++) { now += 3600u * 1000u; c.tick(now); }                  // hourly loop; crosses the holdover (24 h) and the 2^32 wrap
  CHECK(!c.timeValid(now)); CHECK_EQ(c.utcSec(now), 0);
  // 2^32 ms after the fix (49.7 days) the unsigned difference is small again: without tick() this would look valid
  const uint32_t alias = t0 + 0u;                                                      // elapsed == 0 modulo 2^32
  CHECK(!c.timeValid(alias)); CHECK_EQ(c.utcSec(alias + 1000), 0);
  UtcClock e(build); CHECK(e.setFromGnss(build + 10, t0)); e.tick(t0 + 1000); CHECK(e.timeValid(t0 + 1000));   // tick keeps a fresh time
}

TEST(battery_policy_levels_hysteresis_cutoff_and_fail_closed) {
  BatteryPolicy p;
  CHECK(p.level() == qc::BatteryLevel::CRITICAL);                                     // no sample yet: closed
  p.update(3900, false); CHECK(p.state() == BatteryState::OK); CHECK(!p.lowBatteryFlag());
  p.update(3480, false); CHECK(p.state() == BatteryState::LOW); CHECK(p.lowBatteryFlag());
  p.update(3520, false); CHECK(p.state() == BatteryState::LOW);                       // hysteresis: needs 3550
  p.update(3560, false); CHECK(p.state() == BatteryState::OK);
  p.update(3300, false); CHECK(p.state() == BatteryState::CRITICAL); CHECK(p.level() == qc::BatteryLevel::CRITICAL);
  p.update(3380, false); CHECK(p.state() == BatteryState::CRITICAL);
  p.update(3420, false); CHECK(p.state() == BatteryState::LOW);
  p.update(3050, false); CHECK(!p.cutoff());                                          // one low sample is not enough
  p.update(3050, false); CHECK(!p.cutoff());
  p.update(3050, false); CHECK(p.cutoff());                                           // third consecutive one
  p.update(3150, false); CHECK(p.cutoff());                                           // not above 3200 yet
  p.update(3250, false); CHECK(!p.cutoff()); CHECK(p.state() != BatteryState::OK);
  BatteryPolicy n; n.update(3900, false); n.update(3050, false); n.update(3900, false); n.update(3050, false); n.update(3050, false); CHECK(!n.cutoff());   // a good sample resets the run
  BatteryPolicy q; q.update(3900, false); q.update(2800, true); CHECK(q.state() == BatteryState::OK);   // sag under load ignored
  q.update(0, false); CHECK(q.state() == BatteryState::UNKNOWN); CHECK(q.level() == qc::BatteryLevel::CRITICAL); CHECK(!q.cutoff()); CHECK(q.lowBatteryFlag());   // not measurable = signals closed, never CUTOFF
}

TEST(supervisor_limits_and_default_state_are_faults) {
  SupState s; CHECK(!Supervisor::check(s, 0).ok());                                   // never initialised = fault
  s.initialised = true; s.cycleStartMs = 1000;
  CHECK(Supervisor::check(s, 1000).ok()); CHECK(Supervisor::check(s, 1000 + kTCycleMaxMs).ok());
  CHECK(Supervisor::check(s, 1001 + kTCycleMaxMs).fault == SupFault::CYCLE_TIMEOUT);
  s.gnssOn = true; s.gnssOnSinceMs = 1000;
  CHECK(Supervisor::check(s, 1000 + kTFixMaxWarmMs).ok()); CHECK(Supervisor::check(s, 1001 + kTFixMaxWarmMs).fault == SupFault::GNSS_FIX_TIMEOUT);
  s.gnssCold = true; CHECK(Supervisor::check(s, 1000 + 200000).ok()); CHECK(Supervisor::check(s, 1001 + kTFixMaxColdMs).fault == SupFault::GNSS_FIX_TIMEOUT);
  s.gnssOn = false; s.txActive = true; s.txStartMs = 5000;
  CHECK_EQ(kTTxTotalMs, 6000);
  CHECK(Supervisor::check(s, 5000 + 6000).ok()); CHECK(Supervisor::check(s, 5001 + 6000).fault == SupFault::TX_TIMEOUT);
  s.cycleStartMs = 0xFFFFFF00u; s.txActive = false; CHECK(Supervisor::check(s, 0x200u).ok());   // wrap-safe
}

TEST(supervisor_latch_keeps_the_first_fault_until_cleared) {
  SupervisorLatch L; SupState s; s.initialised = true; s.cycleStartMs = 0;
  CHECK(L.update(s, 1000).ok()); CHECK(!L.latched());
  CHECK(L.update(s, kTCycleMaxMs + 1).fault == SupFault::CYCLE_TIMEOUT); CHECK(L.latched());
  s.cycleStartMs = kTCycleMaxMs + 2;                                                  // the application starts the next cycle: the bare check would be ok again
  CHECK(Supervisor::check(s, kTCycleMaxMs + 3).ok());
  CHECK(L.update(s, kTCycleMaxMs + 3).fault == SupFault::CYCLE_TIMEOUT);              // ...the latch still reports the fault
  SupState bad; CHECK(L.update(bad, 5).fault == SupFault::CYCLE_TIMEOUT);             // the first fault wins
  L.clear(); CHECK(!L.latched()); CHECK(L.update(s, kTCycleMaxMs + 4).ok());
  SupervisorLatch M; SupState u; CHECK(M.update(u, 0).fault == SupFault::NOT_INITIALISED);   // not initialised is a fault too
}

TEST(supervisor_fault_sets_the_safe_flag_and_the_governor_denies_with_SAFE) {
  FakeNvsBackend be; NvsStore st(&be); qc::Governor t; t.init(&st, 0, 0); t.clearFaultAndResetCounters();
  qc::Governor g; CHECK(g.init(&st, 1, 0)); qc::GovernorConfig cfg; cfg.signalsEnabled = true; g.configure(cfg);
  auto in = [](uint32_t now) {
    qc::GovInputs i; i.nowMs = now; i.timeValid = true; i.utcSec = 1800000000u; i.state = qc::SysState::EVAL; i.fixPassedFilters = true; i.fenceOk = true; i.signalEligible = true; i.signalsInhibited = false;
    i.battery = qc::BatteryLevel::OK; i.tempOk = true; i.radioTx = false; i.safeFlag = false; i.zone = qc::Zone::YELLOW; i.confirmations = 3; i.distM = 12; i.hdop = 1.2f; i.sats = 9; return i; };
  qc::SignalRequest rq; rq.sound = true;
  SupState s; SupVerdict bad = Supervisor::check(s, 100000);
  qc::GovInputs a = in(100000); bad.applyTo(&a); CHECK(a.safeFlag);
  qc::GovDecision d = g.decide(a, rq); CHECK(!d.sound); CHECK(d.soundReason == qc::Deny::SAFE);
  s.initialised = true; s.cycleStartMs = 0; SupVerdict late = Supervisor::check(s, 100000 + kTCycleMaxMs);
  qc::GovInputs b = in(100000); late.applyTo(&b); d = g.decide(b, rq); CHECK(!d.sound); CHECK(d.soundReason == qc::Deny::SAFE);
  s.cycleStartMs = 99000; SupVerdict ok = Supervisor::check(s, 100000); CHECK(ok.ok());
  qc::GovInputs c = in(100000); ok.applyTo(&c); CHECK(!c.safeFlag); d = g.decide(c, rq); CHECK(d.soundReason != qc::Deny::SAFE); CHECK(d.sound);
  qc::GovInputs e = in(100000); e.safeFlag = true; ok.applyTo(&e); CHECK(e.safeFlag);   // never lowers a flag raised by something else
  qc::GovInputs f; CHECK(f.safeFlag);                                                   // the core's default is deny
}

TEST(boot_loop_guard_five_crashes_in_30_minutes_then_exit_after_6_hours) {
  BootLoopRecord rtc; memset(&rtc, 0xA5, sizeof rtc);
  { BootLoopGuard g; CHECK(g.safe()); g.onBoot(&rtc, nullptr, ResetKind::POWER_ON); CHECK(!g.safe()); }
  auto crashAfterRun = [&](uint32_t runSec, BootLoopGuard* g) { BootLoopGuard x; x.onBoot(&rtc, nullptr, ResetKind::CLEAN); x.onUptime(&rtc, runSec * 1000u); (void)g; BootLoopGuard y; y.onBoot(&rtc, nullptr, ResetKind::CRASH); return y; };
  for (int i = 0; i < 4; i++) { BootLoopGuard y = crashAfterRun(60, nullptr); CHECK(!y.safe()); }   // 4 crashes: not yet
  { BootLoopGuard y = crashAfterRun(60, nullptr); CHECK(y.safe()); CHECK(!y.permanent()); CHECK(y.takePersistRequest()); CHECK(!y.takePersistRequest()); }
  // 6 hours without a crash ends SAFE (5h59 does not)
  BootLoopGuard h; h.onBoot(&rtc, nullptr, ResetKind::CLEAN); CHECK(h.safe());
  h.onUptime(&rtc, 6u * 3600u * 1000u - 1000u); CHECK(h.safe());
  h.onUptime(&rtc, 6u * 3600u * 1000u); CHECK(!h.safe()); CHECK(h.takePersistRequest());
}

TEST(boot_loop_guard_slow_crashes_do_not_accumulate_and_crash_in_safe_restarts_the_hold) {
  BootLoopRecord rtc; memset(&rtc, 0, sizeof rtc);
  { BootLoopGuard g; g.onBoot(&rtc, nullptr, ResetKind::POWER_ON); }
  for (int i = 0; i < 12; i++) { BootLoopGuard a; a.onBoot(&rtc, nullptr, ResetKind::CLEAN); a.onUptime(&rtc, 40u * 60u * 1000u); BootLoopGuard c; c.onBoot(&rtc, nullptr, ResetKind::CRASH); CHECK(!c.safe()); }   // a crash every 40 min
  // enter SAFE with 5 quick crashes, then crash again after 5 h: the 6 h hold restarts
  for (int i = 0; i < 5; i++) { BootLoopGuard a; a.onBoot(&rtc, nullptr, ResetKind::CLEAN); a.onUptime(&rtc, 10000); BootLoopGuard c; c.onBoot(&rtc, nullptr, ResetKind::CRASH); }
  { BootLoopGuard a; a.onBoot(&rtc, nullptr, ResetKind::CLEAN); CHECK(a.safe()); a.onUptime(&rtc, 5u * 3600u * 1000u); CHECK(a.safe()); }
  { BootLoopGuard c; c.onBoot(&rtc, nullptr, ResetKind::CRASH); CHECK(c.safe()); c.onUptime(&rtc, 5u * 3600u * 1000u); CHECK(c.safe()); c.onUptime(&rtc, 6u * 3600u * 1000u); CHECK(!c.safe()); }
}

TEST(boot_loop_guard_three_entries_in_24h_make_safe_permanent_and_survive_power_on) {
  BootLoopRecord rtc; memset(&rtc, 0, sizeof rtc); FakeNvsBackend be;
  { BootLoopGuard g; g.onBoot(&rtc, nullptr, ResetKind::POWER_ON); }
  bool perm = false;
  for (int entry = 0; entry < 3; entry++) {
    for (int i = 0; i < 5; i++) { BootLoopGuard a; a.onBoot(&rtc, nullptr, ResetKind::CLEAN); a.onUptime(&rtc, 5000); BootLoopGuard c; c.onBoot(&rtc, nullptr, ResetKind::CRASH); if (i == 4) { CHECK(c.safe()); perm = c.permanent(); if (c.takePersistRequest()) CHECK(BootLoopGuard::saveCopy(&be, rtc)); } }
    if (entry < 2) { BootLoopGuard a; a.onBoot(&rtc, nullptr, ResetKind::CLEAN); a.onUptime(&rtc, 6u * 3600u * 1000u); CHECK(!a.safe()); }   // leaves SAFE after 6 h
  }
  CHECK(perm);
  { BootLoopGuard a; a.onBoot(&rtc, nullptr, ResetKind::CLEAN); a.onUptime(&rtc, 20u * 3600u * 1000u); CHECK(a.safe()); CHECK(a.permanent()); }   // no 6 h exit
  // power-on: the RTC memory is garbage, the copy in qcnv restores the permanent SAFE
  BootLoopRecord garbage; memset(&garbage, 0x5A, sizeof garbage); BootLoopRecord copy;
  CHECK(BootLoopGuard::loadCopy(&be, &copy));
  { BootLoopGuard p; p.onBoot(&garbage, &copy, ResetKind::POWER_ON); CHECK(p.safe()); CHECK(p.permanent());
    p.clearPermanent(&garbage); CHECK(!p.safe()); CHECK(p.takePersistRequest()); }
}

TEST(boot_loop_guard_unknown_history_counter_saturation_and_copy_checks) {
  BootLoopRecord junk; memset(&junk, 0x3C, sizeof junk);
  { BootLoopGuard g; g.onBoot(&junk, nullptr, ResetKind::CRASH); CHECK(!g.safe()); CHECK_EQ(g.crashTotal(), 1); }   // plan 2.6: nothing readable = count from zero, no SAFE
  memset(&junk, 0x3C, sizeof junk);
  { BootLoopGuard g; g.onBoot(&junk, nullptr, ResetKind::CLEAN); CHECK(!g.safe()); CHECK_EQ(g.crashTotal(), 0); }
  { BootLoopGuard g; g.onBoot(nullptr, nullptr, ResetKind::CRASH); CHECK(g.safe()); }   // no record at all (programming error): closed
  { BootLoopRecord r; memset(&r, 0, sizeof r); BootLoopGuard g; g.onUptime(&r, 1u << 30); CHECK(g.safe()); }   // uptime before onBoot proves nothing
  // the total saturates at 999 instead of wrapping
  BootLoopRecord r; memset(&r, 0, sizeof r); r.crashTotal = 998; BootLoopGuard::seal(&r);
  { BootLoopGuard g; g.onBoot(&r, nullptr, ResetKind::CRASH); CHECK_EQ(g.crashTotal(), 999); }
  { BootLoopGuard g; g.onBoot(&r, nullptr, ResetKind::CRASH); CHECK_EQ(g.crashTotal(), 999); }
  // the qcnv copy: round trip, tamper, default partition, I/O errors
  FakeNvsBackend be; BootLoopRecord out;
  CHECK(!BootLoopGuard::loadCopy(&be, &out)); CHECK(BootLoopGuard::saveCopy(&be, r)); CHECK(BootLoopGuard::loadCopy(&be, &out)); CHECK_EQ(out.crashTotal, 999);
  be.kv["diag/bl1"][8] ^= 1; CHECK(!BootLoopGuard::loadCopy(&be, &out));
  FakeNvsBackend d; d.label = "nvs"; CHECK(!BootLoopGuard::saveCopy(&d, r)); CHECK(!BootLoopGuard::loadCopy(&d, &out)); CHECK_EQ(d.kv.size(), 0);
  FakeNvsBackend f; f.failAllWrites = true; CHECK(!BootLoopGuard::saveCopy(&f, r));
}

TEST(sleep_gate_blocks_on_every_condition_and_defaults_to_busy) {
  SleepInputs d; CHECK(!SleepGate::maySleep(d));
  SleepInputs ok; ok.actuatorActive = ok.txActive = ok.rxActive = ok.gnssReceiving = ok.flashWritePending = ok.provisioning = false; ok.guardPauseConfirmed = true; ok.msSinceRadioEnd = 0xFFFFFFFFu; ok.msToNextEvent = 10000;
  CHECK(SleepGate::maySleep(ok));
  struct C { int which; SleepBlock want; };
  const C cases[] = {{0, SleepBlock::ACTUATOR}, {1, SleepBlock::TX}, {2, SleepBlock::RX}, {3, SleepBlock::FLASH_WRITE}, {4, SleepBlock::GUARD_NOT_PAUSED}, {5, SleepBlock::PROVISIONING}, {6, SleepBlock::GNSS_RX}};
  for (const C& c : cases) {
    SleepInputs x = ok;
    if (c.which == 0) x.actuatorActive = true; else if (c.which == 1) x.txActive = true; else if (c.which == 2) x.rxActive = true;
    else if (c.which == 3) x.flashWritePending = true; else if (c.which == 4) x.guardPauseConfirmed = false; else if (c.which == 6) x.gnssReceiving = true; else x.provisioning = true;
    CHECK(!SleepGate::maySleep(x)); CHECK(SleepGate::blocker(x) == c.want);
  }
  { SleepInputs x = ok; x.msSinceRadioEnd = kRadioTailMs - 1; CHECK(SleepGate::blocker(x) == SleepBlock::RADIO_TAIL); x.msSinceRadioEnd = kRadioTailMs; CHECK(SleepGate::maySleep(x)); }
  { SleepInputs x = ok; x.msToNextEvent = kMinSleepMs - 1; CHECK(SleepGate::blocker(x) == SleepBlock::EVENT_SOON); x.msToNextEvent = kMinSleepMs; CHECK(SleepGate::maySleep(x)); }
  { SleepInputs x; x.actuatorActive = x.txActive = x.rxActive = x.gnssReceiving = x.flashWritePending = x.provisioning = false; x.guardPauseConfirmed = true; CHECK(!SleepGate::maySleep(x)); }   // tail and event fields left at their busy defaults
}
